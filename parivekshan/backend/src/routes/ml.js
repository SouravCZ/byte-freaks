import { Router } from 'express'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { query } from '../db.js'
import { requireAuth, requireRole, districtScopeSql } from '../middleware/auth.js'
import { validateProjectFeatures } from '../middleware/validate.js'

const execFileAsync = promisify(execFile)
const router = Router()

const ANY_AUTHENTICATED = requireRole('admin', 'district_magistrate', 'viewer')
const ML_SERVER_URL = process.env.ML_SERVER_URL || 'http://localhost:8001'
const ML_SHARED_SECRET = process.env.ML_SHARED_SECRET || ''
const ENABLE_RETRAIN = process.env.ENABLE_RETRAIN === 'true'
const RETRAIN_SCRIPT = fileURLToPath(new URL('../../ml/src/retrain_pipeline.py', import.meta.url))
const RETRAIN_CWD = fileURLToPath(new URL('../../ml/src', import.meta.url))
const FEATURE_META_PATH = fileURLToPath(new URL('../../../models/feature_meta.json', import.meta.url))

function loadFeatureMeta() {
  try {
    const meta = JSON.parse(readFileSync(FEATURE_META_PATH, 'utf8'))
    return {
      medians: meta.feature_medians || {},
      modes: meta.categorical_modes || {},
      encoderClasses: meta.encoder_classes || {},
    }
  } catch {
    return { medians: {}, modes: {}, encoderClasses: {} }
  }
}

const { medians: TRAINING_MEDIANS, modes: CATEGORICAL_MODES, encoderClasses: ENCODER_CLASSES } = loadFeatureMeta()

const IMPUTED_DB_FEATURES = [
  'duration_proposed_to_scrutiny',
  'duration_scrutiny_to_notification',
  'duration_notification_to_declaration',
  'duration_declaration_to_award',
  'duration_award_to_compensation',
  'duration_compensation_to_possession',
  'duration_possession_to_closed',
  'area_acquired_hectares',
  'dispute_duration_days',
  'pending_approvals_count',
  'avg_approval_turnaround_days',
  'stakeholder_responsiveness_score',
  'compensation_assessed_inr',
  'compensation_disbursed_inr',
  'compensation_disbursed_pct',
  'displaced_families',
  'rr_progress_percent',
  'cohort_benchmark_days',
  'legal_dispute_flag',
  'documentation_complete',
  'dispute_type',
]

let retrainInFlight = false

async function callMLServer(path, method = 'GET', body = null) {
  const url = `${ML_SERVER_URL}${path}`
  const headers = { 'Content-Type': 'application/json' }
  if (ML_SHARED_SECRET) {
    headers['X-ML-Secret'] = ML_SHARED_SECRET
  }
  const options = {
    method,
    headers,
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
             p.delay_days, p.lead_time_days, p.mouzas_affected
      FROM projects p
      LEFT JOIN blocks b ON b.id = p.block_id
      WHERE TRUE${scope.clause}
      ORDER BY p.code ASC
    `, scope.params)

    const m = TRAINING_MEDIANS
    const allowedTypes = ENCODER_CLASSES.project_type || []
    const allowedStatuses = ENCODER_CLASSES.status || []
    const imputedSet = new Set(IMPUTED_DB_FEATURES)
    const mlProjects = projects.map((p) => {
      const hasFamilies = Number.isFinite(p.mouzas_affected) && p.mouzas_affected > 0
      if (!hasFamilies) imputedSet.add('affected_families')
      const validType = allowedTypes.length === 0 || allowedTypes.includes(p.project_type)
      if (!validType) imputedSet.add('project_type')
      const validStatus = allowedStatuses.length === 0 || allowedStatuses.includes(p.status)
      if (!validStatus) imputedSet.add('status')
      return {
        project_id: p.id,
        project_type: validType ? p.project_type : (CATEGORICAL_MODES.project_type || 'Power Line'),
        status: validStatus ? p.status : (CATEGORICAL_MODES.status || 'completed'),
        dispute_type: 'none',
        duration_proposed_to_scrutiny: m.duration_proposed_to_scrutiny ?? 74,
        duration_scrutiny_to_notification: m.duration_scrutiny_to_notification ?? 60,
        duration_notification_to_declaration: m.duration_notification_to_declaration ?? 120,
        duration_declaration_to_award: m.duration_declaration_to_award ?? 89,
        duration_award_to_compensation: m.duration_award_to_compensation ?? 74,
        duration_compensation_to_possession: m.duration_compensation_to_possession ?? 91,
        duration_possession_to_closed: m.duration_possession_to_closed ?? 59,
        area_acquired_hectares: m.area_acquired_hectares ?? 4.49,
        dispute_duration_days: m.dispute_duration_days ?? 67,
        pending_approvals_count: m.pending_approvals_count ?? 1,
        avg_approval_turnaround_days: m.avg_approval_turnaround_days ?? 32,
        stakeholder_responsiveness_score: m.stakeholder_responsiveness_score ?? 2.7,
        compensation_assessed_inr: m.compensation_assessed_inr ?? 155962.5,
        compensation_disbursed_inr: m.compensation_disbursed_inr ?? 60174.5,
        compensation_disbursed_pct: m.compensation_disbursed_pct ?? 0.499,
        affected_families: hasFamilies ? p.mouzas_affected : (m.affected_families ?? 252),
        displaced_families: m.displaced_families ?? 80,
        rr_progress_percent: m.rr_progress_percent ?? 49.2,
        cohort_benchmark_days: m.cohort_benchmark_days ?? 592,
        legal_dispute_flag: m.legal_dispute_flag ?? 0,
        documentation_complete: m.documentation_complete ?? 1,
        rr_required: p.project_type === 'Resettlement' ? 1 : 0,
      }
    })

    const result = await callMLServer('/batch-predict', 'POST', mlProjects)

    for (const pred of result.predictions) {
      if (!pred.project_id) continue
      const newScore = Math.round(pred.risk_score * 100)
      await query(
        `UPDATE projects
         SET ml_risk_score = $2, ml_risk_category = $3, ml_scored_at = now()
         WHERE id = $1`,
        [pred.project_id, newScore, pred.risk_category || null]
      )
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

    res.json({
      status: 'success',
      predictions_count: result.count,
      imputed_features: Array.from(imputedSet),
      predictions: result.predictions,
    })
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
