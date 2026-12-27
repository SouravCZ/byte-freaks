import test from 'node:test'
import assert from 'node:assert/strict'
import request from 'supertest'

process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-jwt-secret'
process.env.ENABLE_RETRAIN = 'false'

const enabled = process.env.INTEGRATION_DB === '1'
const reason = 'Set INTEGRATION_DB=1, a bootstrapped Postgres/PostGIS DB, and demo passwords to run DB integration tests'

const { pool } = await import('../src/db.js')
const { default: app } = await import('../src/app.js')

const PASSWORDS = {
  admin: process.env.ADMIN_PASSWORD || '',
  district_magistrate: process.env.DISTRICT_MAGISTRATE_PASSWORD || '',
  viewer: process.env.VIEWER_PASSWORD || '',
}
const EMAILS = {
  admin: 'admin@parivekshan.gov.in',
  district_magistrate: 'dm@parivekshan.gov.in',
  viewer: 'viewer@parivekshan.gov.in',
}
const DM_DISTRICT = process.env.DISTRICT_OFFICER_DISTRICT || 'Delhi'
const TOTAL_PROJECTS = Number(process.env.EXPECTED_TOTAL_PROJECTS) || 66
const DISTRICT_PROJECTS = Number(process.env.EXPECTED_DISTRICT_PROJECTS) || 22

async function login(role) {
  const res = await request(app).post('/api/auth/login').send({
    email: EMAILS[role],
    password: PASSWORDS[role],
  })
  assert.equal(res.status, 200, `login failed for ${role}: ${JSON.stringify(res.body)}`)
  assert.equal(res.body.user.role, role)
  assert.ok(res.body.token)
  return res.body.token
}

const tokens = {}
test.before(async () => {
  if (!enabled) return
  for (const role of ['admin', 'district_magistrate', 'viewer']) {
    tokens[role] = await login(role)
  }
})

test('integration: database is bootstrapped with expected synthetic projects', { skip: enabled ? false : reason }, async () => {
  const { rows } = await pool.query('SELECT count(*)::int AS total FROM projects')
  assert.equal(rows[0].total, TOTAL_PROJECTS, 'Run npm run bootstrap before integration tests')
  const scoped = await pool.query('SELECT count(*)::int AS total FROM blocks WHERE district = $1', [DM_DISTRICT])
  assert.equal(scoped.rows[0].total > 0, true, `Unknown DISTRICT_OFFICER_DISTRICT=${DM_DISTRICT}`)
})

test('integration: login succeeds for each demo role', { skip: enabled ? false : reason }, async () => {
  for (const role of ['admin', 'district_magistrate', 'viewer']) {
    assert.equal(typeof tokens[role], 'string')
  }
  const bad = await request(app).post('/api/auth/login').send({
    email: EMAILS.admin,
    password: 'definitely-wrong-password',
  })
  assert.equal(bad.status, 401)
})

test('integration: legacy seed.sql roles (collector, adm, bdo, lao) cannot authenticate', { skip: enabled ? false : reason }, async () => {
  const { rows } = await pool.query(
    `SELECT email, role, is_active, password_hash FROM users WHERE role IN ('collector', 'adm', 'bdo', 'lao')`
  )
  for (const row of rows) {
    assert.equal(row.password_hash, null, `legacy user ${row.email} must have null password_hash`)
    assert.equal(row.is_active, false, `legacy user ${row.email} must be inactive`)
  }
  for (const email of ['admla@parivekshan.gov.in', 'bdo@parivekshan.gov.in', 'lao@parivekshan.gov.in', 'collector@parivekshan.gov.in']) {
    const res = await request(app).post('/api/auth/login').send({ email, password: 'any-password' })
    assert.equal(res.status, 401, `expected 401 for legacy user ${email}`)
  }
})

test('integration: GET /api/projects rejects missing token and accepts valid tokens', { skip: enabled ? false : reason }, async () => {
  const unauth = await request(app).get('/api/projects')
  assert.equal(unauth.status, 401)

  const adminToken = tokens.admin
  const viewerToken = tokens.viewer
  assert.equal((await request(app).get('/api/projects').set('Authorization', `Bearer ${adminToken}`)).status, 200)
  assert.equal((await request(app).get('/api/projects').set('Authorization', `Bearer ${viewerToken}`)).status, 200)
})

test('integration: admin and viewer see all projects; district officer sees only their district', { skip: enabled ? false : reason }, async () => {
  const adminToken = tokens.admin
  const viewerToken = tokens.viewer
  const dmToken = tokens.district_magistrate

  const admin = await request(app).get('/api/projects').set('Authorization', `Bearer ${adminToken}`)
  assert.equal(admin.status, 200)
  assert.equal(admin.body.length, TOTAL_PROJECTS)

  const viewer = await request(app).get('/api/projects').set('Authorization', `Bearer ${viewerToken}`)
  assert.equal(viewer.status, 200)
  assert.equal(viewer.body.length, TOTAL_PROJECTS)

  const dm = await request(app).get('/api/projects').set('Authorization', `Bearer ${dmToken}`)
  assert.equal(dm.status, 200)
  assert.equal(dm.body.length, DISTRICT_PROJECTS, 'unfiltered district scope must restrict rows')
  assert.ok(dm.body.every((p) => p.district === DM_DISTRICT))
})

test('integration: regression for WHERE AND bug in district-scoped project filters', { skip: enabled ? false : reason }, async () => {
  const dmToken = tokens.district_magistrate
  const auth = `Bearer ${dmToken}`
  const { rows: districtBlocks } = await pool.query('SELECT name FROM blocks WHERE district = $1 ORDER BY name', [DM_DISTRICT])
  const { rows: otherBlocks } = await pool.query('SELECT name FROM blocks WHERE district <> $1 ORDER BY name LIMIT 1', [DM_DISTRICT])
  assert.ok(districtBlocks.length > 0)
  assert.ok(otherBlocks.length > 0)

  const byStatus = await request(app).get('/api/projects?status=active').set('Authorization', auth)
  assert.equal(byStatus.status, 200, 'old WHERE AND bug produced a 500 syntax error here')
  assert.ok(byStatus.body.every((p) => p.district === DM_DISTRICT && p.status === 'active'))

  const byBlock = await request(app)
    .get(`/api/projects?block=${encodeURIComponent(districtBlocks[0].name)}`)
    .set('Authorization', auth)
  assert.equal(byBlock.status, 200, 'old WHERE AND bug produced a 500 syntax error here')
  assert.ok(byBlock.body.every((p) => p.district === DM_DISTRICT && p.block === districtBlocks[0].name))

  const outsideBlock = await request(app)
    .get(`/api/projects?block=${encodeURIComponent(otherBlocks[0].name)}`)
    .set('Authorization', auth)
  assert.equal(outsideBlock.status, 200)
  assert.deepEqual(outsideBlock.body, [])
})

test('integration: project detail returns drivers/history/alerts and enforces district scope', { skip: enabled ? false : reason }, async () => {
  const adminToken = tokens.admin
  const dmToken = tokens.district_magistrate
  const { rows } = await pool.query(
    `SELECT p.id, p.code, b.district FROM projects p
     LEFT JOIN blocks b ON b.id = p.block_id
     ORDER BY (b.district = $1) DESC, p.code ASC`,
    [DM_DISTRICT]
  )
  const own = rows.find((r) => r.district === DM_DISTRICT)
  const other = rows.find((r) => r.district !== DM_DISTRICT)
  assert.ok(own && other)

  const detail = await request(app).get(`/api/projects/${own.id}`).set('Authorization', `Bearer ${adminToken}`)
  assert.equal(detail.status, 200)
  assert.equal(detail.body.code, own.code)
  assert.ok(Array.isArray(detail.body.drivers))
  assert.ok(Array.isArray(detail.body.history))
  assert.ok(Array.isArray(detail.body.alerts))

  const dmOwn = await request(app).get(`/api/projects/${own.id}`).set('Authorization', `Bearer ${dmToken}`)
  assert.equal(dmOwn.status, 200)
  const dmOther = await request(app).get(`/api/projects/${other.id}`).set('Authorization', `Bearer ${dmToken}`)
  assert.equal(dmOther.status, 404)
  assert.equal((await request(app).get(`/api/projects/${own.id}`)).status, 401)
})

test('integration: alerts list and patch enforce role and district scope', { skip: enabled ? false : reason }, async () => {
  const adminToken = tokens.admin
  const viewerToken = tokens.viewer
  const dmToken = tokens.district_magistrate
  const { rows: allAlerts } = await pool.query('SELECT id FROM alerts')
  assert.ok(allAlerts.length > 0, 'Run npm run bootstrap before integration tests')

  const viewerList = await request(app).get('/api/alerts').set('Authorization', `Bearer ${viewerToken}`)
  assert.equal(viewerList.status, 200)
  assert.equal(viewerList.body.length, allAlerts.length)

  const dmList = await request(app).get('/api/alerts').set('Authorization', `Bearer ${dmToken}`)
  assert.equal(dmList.status, 200)
  const { rows: dmAlertIds } = await pool.query(
    `SELECT a.id FROM alerts a JOIN projects p ON p.id = a.project_id
     JOIN blocks b ON b.id = p.block_id WHERE b.district = $1`,
    [DM_DISTRICT]
  )
  assert.equal(dmList.body.length, dmAlertIds.length)

  const target = allAlerts[0].id
  const original = await pool.query('SELECT is_read FROM alerts WHERE id = $1', [target])
  try {
    const viewerPatch = await request(app).patch(`/api/alerts/${target}`)
      .set('Authorization', `Bearer ${viewerToken}`).send({ is_read: true })
    assert.equal(viewerPatch.status, 403)

    const adminPatch = await request(app).patch(`/api/alerts/${target}`)
      .set('Authorization', `Bearer ${adminToken}`).send({ is_read: true })
    assert.equal(adminPatch.status, 200)
    assert.equal(adminPatch.body.is_read, true)
  } finally {
    await pool.query('UPDATE alerts SET is_read = $2 WHERE id = $1', [target, original.rows[0].is_read])
  }

  if (dmAlertIds.length) {
    const own = await request(app).patch(`/api/alerts/${dmAlertIds[0].id}`)
      .set('Authorization', `Bearer ${dmToken}`).send({ is_read: true })
    assert.equal(own.status, 200)
    await pool.query('UPDATE alerts SET is_read = FALSE WHERE id = $1', [dmAlertIds[0].id])
  }
  const outside = allAlerts.find((a) => !dmAlertIds.some((d) => d.id === a.id))
  if (outside) {
    const denied = await request(app).patch(`/api/alerts/${outside.id}`)
      .set('Authorization', `Bearer ${dmToken}`).send({ is_read: true })
    assert.equal(denied.status, 404)
  }
})

test('integration: ML proxy forwards to mocked ML server and enforces auth', { skip: enabled ? false : reason }, async () => {
  const adminToken = tokens.admin
  const viewerToken = tokens.viewer
  const originalFetch = global.fetch
  const calls = []
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null })
    if (String(url).endsWith('/health')) {
      return { ok: true, status: 200, json: async () => ({ status: 'healthy', model_loaded: true }) }
    }
    if (String(url).endsWith('/model/info')) {
      return { ok: true, status: 200, json: async () => ({ model_version: 'mock-v1' }) }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ risk_category: 'Medium', risk_score: 0.5, count: 0, predictions: [] }),
    }
  }
  try {
    assert.equal((await request(app).get('/api/ml/info')).status, 401)

    const info = await request(app).get('/api/ml/info').set('Authorization', `Bearer ${viewerToken}`)
    assert.equal(info.status, 200)
    assert.equal(info.body.model_version, 'mock-v1')

    const predict = await request(app).post('/api/ml/predict')
      .set('Authorization', `Bearer ${viewerToken}`).send({ project_type: 'Highway' })
    assert.equal(predict.status, 200)
    assert.equal(predict.body.risk_category, 'Medium')
    assert.equal(calls.at(-1).body.project_type, 'Highway')

    const batch = await request(app).post('/api/ml/batch-predict')
      .set('Authorization', `Bearer ${adminToken}`)
    assert.equal(batch.status, 200)
    assert.equal(batch.body.predictions_count, 0)
    assert.ok(Array.isArray(batch.body.imputed_features))
    assert.ok(batch.body.imputed_features.includes('cohort_benchmark_days'))
    const batchCall = calls.find((c) => c.url.endsWith('/batch-predict'))
    assert.ok(batchCall)
    assert.equal(batchCall.body.length, TOTAL_PROJECTS)
    assert.equal(batchCall.body[0].dispute_type, 'none')
    assert.equal(batchCall.body[0].avg_approval_turnaround_days, 32)
    assert.equal(batchCall.body[0].cohort_benchmark_days, 592)
    assert.equal(batchCall.body[0].compensation_assessed_inr, 155962.5)

    const viewerBatch = await request(app).post('/api/ml/batch-predict')
      .set('Authorization', `Bearer ${viewerToken}`)
    assert.equal(viewerBatch.status, 403)

    global.fetch = async () => { throw new Error('connection refused') }
    const down = await request(app).get('/api/ml/health')
    assert.equal(down.status, 503)
  } finally {
    global.fetch = originalFetch
  }
})

test('integration: batch-predict writes ml_risk_score/category idempotently without overwriting seed risk_score', { skip: enabled ? false : reason }, async () => {
  const adminToken = tokens.admin
  const { rows: before } = await pool.query('SELECT id, risk_score FROM projects ORDER BY code ASC')
  const originalFetch = global.fetch
  global.fetch = async (url, options = {}) => {
    if (String(url).endsWith('/batch-predict')) {
      const items = JSON.parse(options.body)
      return {
        ok: true,
        status: 200,
        json: async () => ({
          count: items.length,
          predictions: items.map((item, idx) => ({
            project_id: item.project_id,
            risk_score: ((idx % 4) + 1) * 0.2,
            risk_category: ['Low', 'Medium', 'High', 'Critical'][idx % 4],
            top_factors: [{ feature: 'compensation_gap_pct', value: 0.5, impact: 0.12 }],
          })),
        }),
      }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    const first = await request(app).post('/api/ml/batch-predict').set('Authorization', `Bearer ${adminToken}`)
    assert.equal(first.status, 200)
    assert.equal(first.body.predictions_count, TOTAL_PROJECTS)

    const { rows: afterFirst } = await pool.query(
      'SELECT id, risk_score, ml_risk_score, ml_risk_category, ml_scored_at FROM projects ORDER BY code ASC'
    )
    assert.deepEqual(
      afterFirst.map((r) => r.risk_score),
      before.map((r) => r.risk_score),
      'seed risk_score must not be overwritten by batch-predict'
    )
    assert.ok(afterFirst.every((r) => r.ml_risk_score !== null && r.ml_risk_category !== null && r.ml_scored_at !== null))

    const second = await request(app).post('/api/ml/batch-predict').set('Authorization', `Bearer ${adminToken}`)
    assert.equal(second.status, 200)
    const { rows: afterSecond } = await pool.query(
      'SELECT id, risk_score, ml_risk_score, ml_risk_category FROM projects ORDER BY code ASC'
    )
    assert.deepEqual(
      afterSecond.map((r) => ({ id: r.id, risk_score: r.risk_score, ml_risk_score: r.ml_risk_score, ml_risk_category: r.ml_risk_category })),
      afterFirst.map((r) => ({ id: r.id, risk_score: r.risk_score, ml_risk_score: r.ml_risk_score, ml_risk_category: r.ml_risk_category })),
      'running batch-predict twice must produce identical results'
    )
  } finally {
    global.fetch = originalFetch
  }
})

test.after(async () => {
  await pool.end()
})
