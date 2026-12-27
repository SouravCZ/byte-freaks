import { Router } from 'express'
import { query } from '../db.js'
import { requireAuth, requireRole, isDistrictScoped, districtScopeSql } from '../middleware/auth.js'
import { validateProjectCreate, validateAlertPatch } from '../middleware/validate.js'

const router = Router()

const ANY_AUTHENTICATED = requireRole('admin', 'district_magistrate', 'viewer')
const WRITERS = requireRole('admin', 'district_magistrate')

// GET /api/health - DB connectivity health check (public)
router.get('/health', async (_req, res) => {
  try {
    await query('SELECT 1')
    res.json({ status: 'ok', database: 'connected' })
  } catch (err) {
    res.status(503).json({ status: 'error', database: 'disconnected', message: err.message })
  }
})

// GET /api/stats - aggregate dashboard KPIs (scoped)
router.get('/stats', requireAuth, ANY_AUTHENTICATED, async (req, res) => {
  const scope = districtScopeSql(req.user, 1, 'b')
  const p = scope.params
  try {
    const [projects, highRisk, blocks, alerts, parcels] = await Promise.all([
      query(
        `SELECT count(*)::int AS total FROM projects p LEFT JOIN blocks b ON b.id = p.block_id WHERE TRUE${scope.clause}`,
        p
      ),
      query(
        `SELECT count(*)::int AS total FROM projects p LEFT JOIN blocks b ON b.id = p.block_id
         WHERE p.risk_score >= 75${scope.clause}`,
        p
      ),
      query(
        `SELECT count(*)::int AS total FROM blocks b WHERE TRUE${scope.clause}`,
        p
      ),
      query(
        `SELECT count(*)::int AS total FROM alerts a
         LEFT JOIN projects p ON p.id = a.project_id
         LEFT JOIN blocks b ON b.id = p.block_id
         WHERE NOT a.is_read${scope.clause}`,
        p
      ),
      query(
        `SELECT COALESCE(sum(p.mouzas_affected), 0)::int AS total FROM projects p
         LEFT JOIN blocks b ON b.id = p.block_id WHERE TRUE${scope.clause}`,
        p
      ),
    ])

    res.json({
      totalProjects: projects.rows[0].total,
      highRiskProjects: highRisk.rows[0].total,
      totalBlocks: blocks.rows[0].total,
      unreadAlerts: alerts.rows[0].total,
      mouzasTracked: parcels.rows[0].total,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// GET /api/projects - list projects (optional ?status= & ?block= filters, scoped)
router.get('/projects', requireAuth, ANY_AUTHENTICATED, async (req, res) => {
  const { status, block } = req.query
  const conditions = []
  const params = []

  if (status) {
    params.push(status)
    conditions.push(`p.status = $${params.length}`)
  }
  if (block) {
    params.push(block)
    conditions.push(`b.name = $${params.length}`)
  }
  const scope = districtScopeSql(req.user, params.length + 1, 'b')
  params.push(...scope.params)
  if (scope.clause) conditions.push(scope.clause.trim().replace(/^AND\s+/i, ''))

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
  const text = `
    SELECT p.id, p.code, p.name, p.project_type, p.description,
           p.status, p.risk_score, p.ml_risk_score, p.ml_risk_category, p.ml_scored_at,
           p.delay_days, p.lead_time_days,
           p.mouzas_affected, p.start_date, p.target_date,
           p.latitude, p.longitude,
           b.name AS block, b.district
    FROM projects p
    LEFT JOIN blocks b ON b.id = p.block_id
    ${where}
    ORDER BY p.risk_score DESC
  `
  try {
    const { rows } = await query(text, params)
    res.json(rows)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// GET /api/projects/:id - single project with drivers + history (scoped)
router.get('/projects/:id', requireAuth, ANY_AUTHENTICATED, async (req, res) => {
  try {
    const { id } = req.params
    const scope = districtScopeSql(req.user, 2, 'b')
    const projectRows = await query(
      `SELECT p.id, p.code, p.name, p.project_type, p.description,
              p.status, p.risk_score, p.ml_risk_score, p.ml_risk_category, p.ml_scored_at,
              p.delay_days, p.lead_time_days,
              p.mouzas_affected, p.start_date, p.target_date, p.actual_date,
              p.latitude, p.longitude,
              b.name AS block, b.district
       FROM projects p
       LEFT JOIN blocks b ON b.id = p.block_id
       WHERE p.id = $1${scope.clause}`,
      [id, ...scope.params]
    )

    if (projectRows.rows.length === 0) {
      return res.status(404).json({ error: 'Project not found' })
    }

    const [drivers, history, alerts] = await Promise.all([
      query('SELECT factor, impact_pct, rank FROM risk_drivers WHERE project_id = $1 ORDER BY rank NULLS LAST', [id]),
      query('SELECT recorded_on, risk_score FROM risk_history WHERE project_id = $1 ORDER BY recorded_on', [id]),
      query('SELECT id, severity, title, message, is_read, created_at FROM alerts WHERE project_id = $1 ORDER BY created_at DESC', [id]),
    ])

    res.json({ ...projectRows.rows[0], drivers: drivers.rows, history: history.rows, alerts: alerts.rows })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// POST /api/projects - create a project
router.post('/projects', requireAuth, WRITERS, validateProjectCreate, async (req, res) => {
  const { code, name, block, project_type, description, status, risk_score, delay_days, lead_time_days, mouzas_affected, start_date, target_date } = req.body

  try {
    const blockRow = block
      ? await query('SELECT id, district FROM blocks WHERE name = $1', [block])
      : { rows: [] }

    if (isDistrictScoped(req.user)) {
      const blockDistrict = blockRow.rows.length ? blockRow.rows[0].district : null
      if (blockDistrict !== req.user.district) {
        return res.status(403).json({ error: 'Cannot create a project outside your district' })
      }
    }

    const { rows } = await query(
      `INSERT INTO projects
        (code, name, block_id, project_type, description, status,
         risk_score, delay_days, lead_time_days, mouzas_affected, start_date, target_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING id, code, name, status, risk_score`,
      [
        code.trim(), name.trim(),
        blockRow.rows.length ? blockRow.rows[0].id : null,
        project_type || 'Infrastructure',
        description || null,
        status || 'active',
        risk_score ?? 0,
        delay_days ?? 0,
        lead_time_days ?? 0,
        mouzas_affected ?? 0,
        start_date || null,
        target_date || null,
      ]
    )
    res.status(201).json(rows[0])
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// GET /api/blocks - list all blocks (scoped)
router.get('/blocks', requireAuth, ANY_AUTHENTICATED, async (req, res) => {
  const scope = districtScopeSql(req.user, 1, 'b')
  try {
    const { rows } = await query(
      `SELECT id, name, district, mouza_count, risk_score FROM blocks b WHERE TRUE${scope.clause} ORDER BY risk_score DESC`,
      scope.params
    )
    res.json(rows)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// GET /api/alerts - list alerts (optional ?unread=true, scoped)
router.get('/alerts', requireAuth, ANY_AUTHENTICATED, async (req, res) => {
  const unreadOnly = req.query.unread === 'true'
  const scope = districtScopeSql(req.user, 1, 'b')
  const text = `
    SELECT a.id, a.severity, a.title, a.message, a.is_read, a.created_at,
           COALESCE(p.name, 'General') AS project_name, p.code AS project_code
    FROM alerts a
    LEFT JOIN projects p ON p.id = a.project_id
    LEFT JOIN blocks b ON b.id = p.block_id
    WHERE TRUE${unreadOnly ? ' AND a.is_read = FALSE' : ''}${scope.clause}
    ORDER BY a.created_at DESC
  `
  try {
    const { rows } = await query(text, scope.params)
    res.json(rows)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// GET /api/users - list all users (admin only)
router.get('/users', requireAuth, requireRole('admin'), async (_req, res) => {
  try {
    const { rows } = await query(
      'SELECT id, name, designation, department, email, role, district, is_active, created_at FROM users ORDER BY created_at DESC'
    )
    res.json(rows)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// PATCH /api/alerts/:id - mark read/unread (scoped)
router.patch('/alerts/:id', requireAuth, WRITERS, validateAlertPatch, async (req, res) => {
  const { is_read } = req.body
  try {
    const scope = districtScopeSql(req.user, 3, 'b')
    const { rows } = await query(
      `UPDATE alerts a SET is_read = $2
       FROM projects p LEFT JOIN blocks b ON b.id = p.block_id
       WHERE a.id = $1 AND a.project_id = p.id${scope.clause}
       RETURNING a.id, a.is_read`,
      [req.params.id, Boolean(is_read), ...scope.params]
    )
    if (rows.length === 0) return res.status(404).json({ error: 'Alert not found' })
    res.json(rows[0])
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

export default router
