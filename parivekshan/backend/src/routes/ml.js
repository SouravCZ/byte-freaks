import { Router } from 'express'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { query } from '../db.js'
import { requireAuth, requireRole, districtScopeSql } from '../middleware/auth.js'
import { validateProjectFeatures } from '../middleware/validate.js'

const execFileAsync = promisify(execFile)
const router = Router()

const ANY_AUTHENTICATED = requireRole('admin', 'district_magistrate', 'viewer')
const ML_SERVER_URL = process.env.ML_SERVER_URL || 'http://localhost:8001'
const ENABLE_RETRAIN = process.env.ENABLE_RETRAIN === 'true'
const RETRAIN_SCRIPT = fileURLToPath(new URL('../../ml/src/retrain_pipeline.py', import.meta.url))
const RETRAIN_CWD = fileURLToPath(new URL('../../ml/src', import.meta.url))

let retrainInFlight = false

async function callMLServer(path, method = 'GET', body = null) {
  const url = `${ML_SERVER_URL}${path}`
  const options = {
    method,
    headers: { 'Content-Type': 'application/json' },
  }
  if (body) {
    options.body = JSON.stringify(body)
  }
  const response = await fetch(url, options)
  if (!response.ok) {
    const error = await response.text()
    throw new Error(`ML Server error: ${response.status} - ${error}`)
  }
  return response.json()
}

router.get('/health', async (_req, res) => {
  try {
    const result = await callMLServer('/health')
    res.json(result)
  } catch (err) {
    res.status(503).json({ status: 'error', message: 'ML server unavailable', detail: err.message })
  }
})

router.get('/info', requireAuth, ANY_AUTHENTICATED, async (_req, res) => {
  try {
    res.json(await callMLServer('/model/info'))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/features', requireAuth, ANY_AUTHENTICATED, async (_req, res) => {
  try {
    res.json(await callMLServer('/model/features'))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/predict', requireAuth, ANY_AUTHENTICATED, validateProjectFeatures, async (req, res) => {
  try {
    res.json(await callMLServer('/predict', 'POST', req.body))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/simulate', requireAuth, ANY_AUTHENTICATED, validateProjectFeatures, async (req, res) => {
  try {
    res.json(await callMLServer('/simulate', 'POST', req.body))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/batch-predict', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const scope = districtScopeSql(req.user, 1, 'b')
    const { rows: projects } = await query(`
      SELECT p.id, p.code, p.name, p.project_type, p.status,
             p.risk_score, p.delay_days, p.lead_time_days,
             p.mouzas_affected,
             b.name as state, b.district
      FROM projects p
      LEFT JOIN blocks b ON b.id = p.block_id
      WHERE TRUE${scope.clause}
      ORDER BY p.risk_score DESC
    `, scope.params)

    const mlProjects = projects.map(p => ({
      project_id: p.id,
      project_type: p.project_type || 'Infrastructure',
      state: p.state || 'Maharashtra',
      status: p.status || 'active',
      dispute_type: 'none',
      area_acquired_hectares: p.mouzas_affected * 2.5 || 5.0,
      dispute_duration_days: p.delay_days || 0,
      pending_approvals_count: Math.floor((p.risk_score || 0) / 25),
      avg_approval_turnaround_days: 20.0,
      stakeholder_responsiveness_score: Math.max(1, 10 - (p.risk_score || 0) / 10),
      compensation_assessed_inr: 500000,
      compensation_disbursed_inr: 500000 * (1 - (p.risk_score || 0) / 100),
      compensation_disbursed_pct: 1 - (p.risk_score || 0) / 100,
      affected_families: p.mouzas_affected * 8 || 50,
      displaced_families: Math.floor((p.mouzas_affected * 8 || 50) * 0.4),
      rr_progress_percent: Math.max(0, 100 - (p.risk_score || 0)),
      cohort_benchmark_days: 600,
      legal_dispute_flag: p.risk_score > 60 ? 1 : 0,
      documentation_complete: p.risk_score < 50 ? 1 : 0,
      rr_required: p.project_type === 'Resettlement' ? 1 : 0,
    }))

    const result = await callMLServer('/batch-predict', 'POST', mlProjects)

    for (const pred of result.predictions) {
      if (!pred.project_id) continue
      const newScore = Math.round(pred.risk_score * 100)
      await query('UPDATE projects SET risk_score = $2 WHERE id = $1', [pred.project_id, newScore])
      await query('DELETE FROM risk_drivers WHERE project_id = $1', [pred.project_id])
      if (pred.top_factors) {
        for (let i = 0; i < pred.top_factors.length; i++) {
          const factor = pred.top_factors[i]
          const impactPct = Math.min(100, Math.abs(factor.impact) * 100)
          await query(
            `INSERT INTO risk_drivers (project_id, factor, impact_pct, rank)
             VALUES ($1, $2, $3, $4)`,
            [pred.project_id, factor.feature, impactPct, i + 1]
          )
        }
      }
    }

    res.json({ status: 'success', predictions_count: result.count, predictions: result.predictions })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/retrain', requireAuth, requireRole('admin'), async (_req, res) => {
  if (!ENABLE_RETRAIN) {
    return res.status(403).json({ error: 'Retraining is disabled (set ENABLE_RETRAIN=true)' })
  }
  if (retrainInFlight) {
    return res.status(409).json({ error: 'A retrain is already running' })
  }
  retrainInFlight = true
  try {
    const { stdout } = await execFileAsync('python', [RETRAIN_SCRIPT], {
      cwd: RETRAIN_CWD,
      timeout: 300000,
      shell: false,
    })
    res.json({ status: 'success', output: stdout })
  } catch (err) {
    res.status(500).json({ error: err.message, output: err.stdout || '' })
  } finally {
    retrainInFlight = false
  }
})

router.get('/registry', requireAuth, ANY_AUTHENTICATED, async (_req, res) => {
  try {
    const { rows } = await query('SELECT * FROM model_registry ORDER BY created_at DESC LIMIT 10')
    res.json(rows)
  } catch (_err) {
    res.json([])
  }
})

export default router
