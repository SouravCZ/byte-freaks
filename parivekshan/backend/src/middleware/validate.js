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

export function validateProjectFeatures(req, res, next) {
  const b = req.body
  if (!isPlainObject(b) && !Array.isArray(b)) return fail(res, 'Request body must be an object or array')
  next()
}

export { ALLOWED_SEVERITIES }
