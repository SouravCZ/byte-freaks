const ALLOWED_PROJECT_STATUSES = ['planned', 'active', 'on_hold', 'completed', 'cancelled']
const ALLOWED_SEVERITIES = ['critical', 'high', 'moderate', 'low', 'info']

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function fail(res, msg) {
  return res.status(400).json({ error: msg })
}

export function validateProjectCreate(req, res, next) {
  const b = req.body
  if (!isPlainObject(b)) return fail(res, 'Request body must be a JSON object')
  if (typeof b.code !== 'string' || !b.code.trim()) return fail(res, 'code is required')
  if (typeof b.name !== 'string' || !b.name.trim()) return fail(res, 'name is required')
  if (b.code.length > 100 || b.name.length > 300) return fail(res, 'code or name too long')
  if (b.status !== undefined && !ALLOWED_PROJECT_STATUSES.includes(b.status)) {
    return fail(res, 'invalid status')
  }
  const numFields = ['risk_score', 'delay_days', 'lead_time_days', 'mouzas_affected']
  for (const f of numFields) {
    if (b[f] !== undefined && b[f] !== null && (typeof b[f] !== 'number' || !Number.isFinite(b[f]))) {
      return fail(res, `${f} must be a finite number`)
    }
  }
  if (b.risk_score !== undefined && b.risk_score !== null && (b.risk_score < 0 || b.risk_score > 100)) {
    return fail(res, 'risk_score must be between 0 and 100')
  }
  for (const f of ['start_date', 'target_date']) {
    if (b[f] !== undefined && b[f] !== null && (typeof b[f] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b[f]))) {
      return fail(res, `${f} must be YYYY-MM-DD`)
    }
  }
  next()
}

export function validateAlertPatch(req, res, next) {
  const b = req.body
  if (!isPlainObject(b) || typeof b.is_read !== 'boolean') {
    return fail(res, 'is_read must be a boolean')
  }
  next()
}

export function validateLogin(req, res, next) {
  const b = req.body
  if (!isPlainObject(b)) return fail(res, 'Request body must be a JSON object')
  if (typeof b.email !== 'string' || !b.email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email)) {
    return fail(res, 'valid email is required')
  }
  if (typeof b.password !== 'string' || !b.password) {
    return fail(res, 'password is required')
  }
  next()
}

const ML_ENUMS = {
  project_type: ['Border Infrastructure', 'Highway', 'Industrial', 'Power Line', 'Railway', 'Resettlement'],
  status: ['active', 'completed', 'on_hold', 'planned'],
  dispute_type: ['boundary', 'compensation', 'encroachment', 'legal_challenge', 'none', 'title_dispute'],
}

const ML_RANGES = {
  area_acquired_hectares: [0.0001, 100000],
  dispute_duration_days: [0, 10000],
  pending_approvals_count: [0, 1000],
  avg_approval_turnaround_days: [0, 3650],
  stakeholder_responsiveness_score: [0, 100],
  compensation_assessed_inr: [0, 1e12],
  compensation_disbursed_inr: [0, 1e12],
  compensation_disbursed_pct: [0, 100],
  affected_families: [0, 1000000],
  displaced_families: [0, 1000000],
  rr_progress_percent: [0, 100],
  cohort_benchmark_days: [1, 10000],
  legal_dispute_flag: [0, 1],
  documentation_complete: [0, 1],
  rr_required: [0, 1],
  duration_proposed_to_scrutiny: [0, 10000],
  duration_scrutiny_to_notification: [0, 10000],
  duration_notification_to_declaration: [0, 10000],
  duration_declaration_to_award: [0, 10000],
  duration_award_to_compensation: [0, 10000],
  duration_compensation_to_possession: [0, 10000],
  duration_possession_to_closed: [0, 10000],
}

function validateFeatureObject(obj) {
  if (!isPlainObject(obj)) return 'Feature payload must be a JSON object'
  for (const [field, allowed] of Object.entries(ML_ENUMS)) {
    if (obj[field] !== undefined && obj[field] !== null && !allowed.includes(obj[field])) {
      return `Invalid ${field}: must be one of ${allowed.join(', ')}`
    }
  }
  for (const [field, [min, max]] of Object.entries(ML_RANGES)) {
    if (obj[field] === undefined || obj[field] === null) continue
    if (typeof obj[field] !== 'number' || !Number.isFinite(obj[field])) {
      return `${field} must be a finite number`
    }
    if (obj[field] < min || obj[field] > max) {
      return `${field} must be between ${min} and ${max}`
    }
  }
  return null
}

export function validateProjectFeatures(req, res, next) {
  const b = req.body
  if (!isPlainObject(b) && !Array.isArray(b)) return fail(res, 'Request body must be an object or array')
  const items = Array.isArray(b)
    ? b
    : (isPlainObject(b.project) ? [b.project, ...(isPlainObject(b.modified_features) ? [b.modified_features] : [])] : [b])
  for (const item of items) {
    const err = validateFeatureObject(item)
    if (err) return fail(res, err)
  }
  next()
}

export { ALLOWED_SEVERITIES }
