import test from 'node:test'
import assert from 'node:assert/strict'
import bcrypt from 'bcryptjs'
import request from 'supertest'

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret'
process.env.ENABLE_RETRAIN = 'false'

const { pool } = await import('../src/db.js')
const { signToken } = await import('../src/middleware/auth.js')
const { default: app } = await import('../src/app.js')

const TEST_HASH = await bcrypt.hash('correct-password', 4)
const USERS = [
  { id: 1, email: 'admin@parivekshan.gov.in', role: 'admin', district: null, is_active: true, password_hash: TEST_HASH },
  { id: 2, email: 'dm@parivekshan.gov.in', role: 'district_magistrate', district: 'West Bengal', is_active: true, password_hash: TEST_HASH },
  { id: 3, email: 'viewer@parivekshan.gov.in', role: 'viewer', district: null, is_active: true, password_hash: TEST_HASH },
  { id: 4, email: 'old@parivekshan.gov.in', role: 'collector', district: 'Delhi', is_active: true, password_hash: TEST_HASH },
  { id: 5, email: 'inactive@parivekshan.gov.in', role: 'admin', district: null, is_active: false, password_hash: TEST_HASH },
]

let calls = []
const originalQuery = pool.query

function resetDb() {
  calls = []
  pool.query = async (text, params = []) => {
    calls.push({ text, params })
    if (text.includes('SELECT 1')) return { rows: [{ '?column?': 1 }] }
    if (text.includes('SELECT version()')) return { rows: [{ version: 'PostgreSQL test' }] }
    if (text.includes('FROM users WHERE lower(email)')) {
      const email = params[0]
      return { rows: USERS.filter((u) => u.email.toLowerCase() === email) }
    }
    if (text.includes('FROM blocks WHERE name')) {
      return { rows: params[0] === 'TestBlock' ? [{ id: 10, district: 'West Bengal' }] : [] }
    }
    if (text.includes('INSERT INTO projects')) {
      return { rows: [{ id: 99, code: params[0], name: params[1], status: params[5], risk_score: params[6] }] }
    }
    if (text.includes('SELECT id, name, district FROM blocks') || text.includes('FROM blocks b')) {
      return { rows: [{ id: 10, name: 'TestBlock', district: 'West Bengal', mouza_count: 5, risk_score: 10 }] }
    }
    if (text.includes('FROM projects p')) return { rows: [] }
    if (text.includes('FROM alerts a')) return { rows: [] }
    if (text.includes('UPDATE alerts a')) return { rows: [] }
    if (text.includes('FROM users ORDER BY')) return { rows: USERS.map(({ password_hash: _hash, ...u }) => u) }
    if (text.includes('count(*)')) return { rows: [{ total: 0 }] }
    if (text.includes('COALESCE(sum')) return { rows: [{ total: 0 }] }
    return { rows: [] }
  }
}

const originalFetch = global.fetch

test.beforeEach(() => {
  resetDb()
  global.fetch = async (url, options) => {
    if (String(url).endsWith('/health')) {
      return { ok: true, status: 200, json: async () => ({ status: 'healthy' }) }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        echoUrl: String(url),
        method: options?.method || 'GET',
        body: options?.body ? JSON.parse(options.body) : null,
        risk_category: 'Medium',
        risk_score: 0.5,
        count: 1,
        predictions: [],
      }),
    }
  }
})

test.afterEach(() => {
  pool.query = originalQuery
  global.fetch = originalFetch
})

const adminToken = () => signToken(USERS[0])
const dmToken = () => signToken(USERS[1])
const viewerToken = () => signToken(USERS[2])

test('health endpoint is public and checks DB connectivity', async () => {
  const ok = await request(app).get('/api/health')
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.body, { status: 'ok', database: 'connected' })

  pool.query = async () => { throw new Error('db down') }
  const bad = await request(app).get('/api/health')
  assert.equal(bad.status, 503)
  assert.equal(bad.body.database, 'disconnected')
})

test('auth login success and failure cases', async () => {
  const ok = await request(app).post('/api/auth/login').send({
    email: 'ADMIN@parivekshan.gov.in',
    password: 'correct-password',
  })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.user.role, 'admin')
  assert.equal(ok.body.user.email, 'admin@parivekshan.gov.in')
  assert.ok(ok.body.token)

  const wrong = await request(app).post('/api/auth/login').send({
    email: 'admin@parivekshan.gov.in',
    password: 'wrong',
  })
  assert.equal(wrong.status, 401)

  const missing = await request(app).post('/api/auth/login').send({ email: 'not-an-email' })
  assert.equal(missing.status, 400)

  const inactive = await request(app).post('/api/auth/login').send({
    email: 'inactive@parivekshan.gov.in',
    password: 'correct-password',
  })
  assert.equal(inactive.status, 401)

  const badRole = await request(app).post('/api/auth/login').send({
    email: 'old@parivekshan.gov.in',
    password: 'correct-password',
  })
  assert.equal(badRole.status, 403)

  for (const legacyRole of ['collector', 'adm', 'bdo', 'lao']) {
    const orig = pool.query
    pool.query = async () => ({
      rows: [{ id: `legacy-${legacyRole}`, email: `${legacyRole}@parivekshan.gov.in`, role: legacyRole, district: null, is_active: true, password_hash: 'x' }],
    })
    const res = await request(app).post('/api/auth/login').send({
      email: `${legacyRole}@parivekshan.gov.in`,
      password: 'any-password',
    })
    pool.query = orig
    assert.equal(res.status, 401)
  }
})

test('protected routes reject missing or invalid tokens', async () => {
  for (const path of ['/api/stats', '/api/projects', '/api/blocks', '/api/alerts', '/api/users', '/api/ml/info']) {
    const res = await request(app).get(path)
    assert.equal(res.status, 401, `expected 401 on ${path}`)
  }
  const bad = await request(app).get('/api/projects').set('Authorization', 'Bearer not-a-jwt')
  assert.equal(bad.status, 401)
})

test('role-based access control on protected routes', async () => {
  assert.equal((await request(app).get('/api/users').set('Authorization', `Bearer ${viewerToken()}`)).status, 403)
  assert.equal((await request(app).get('/api/users').set('Authorization', `Bearer ${adminToken()}`)).status, 200)

  assert.equal(
    (await request(app).post('/api/projects').set('Authorization', `Bearer ${viewerToken()}`)
      .send({ code: 'P1', name: 'Project 1' })).status,
    403
  )
  assert.equal(
    (await request(app).patch('/api/alerts/1').set('Authorization', `Bearer ${viewerToken()}`)
      .send({ is_read: true })).status,
    403
  )
  assert.equal(
    (await request(app).post('/api/ml/retrain').set('Authorization', `Bearer ${adminToken()}`)).status,
    403
  )
})

test('district scoping applies to district magistrate queries and writes', async () => {
  const dmRes = await request(app).get('/api/projects').set('Authorization', `Bearer ${dmToken()}`)
  assert.equal(dmRes.status, 200)
  const projectCall = calls.find((c) => c.text.includes('FROM projects p'))
  assert.match(projectCall.text, /b\.district = \$1/)
  assert.deepEqual(projectCall.params, ['West Bengal'])

  calls = []
  const adminRes = await request(app).get('/api/projects').set('Authorization', `Bearer ${adminToken()}`)
  assert.equal(adminRes.status, 200)
  const adminCall = calls.find((c) => c.text.includes('FROM projects p'))
  assert.doesNotMatch(adminCall.text, /b\.district =/)

  const forbidden = await request(app).post('/api/projects')
    .set('Authorization', `Bearer ${dmToken()}`)
    .send({ code: 'P2', name: 'Outside district', block: 'OtherBlock' })
  assert.equal(forbidden.status, 403)

  const allowed = await request(app).post('/api/projects')
    .set('Authorization', `Bearer ${dmToken()}`)
    .send({ code: 'P3', name: 'Inside district', block: 'TestBlock' })
  assert.equal(allowed.status, 201)
})

test('input validation returns 400 on invalid payloads', async () => {
  const auth = `Bearer ${adminToken()}`
  assert.equal((await request(app).post('/api/projects').set('Authorization', auth).send({ name: 'No code' })).status, 400)
  assert.equal(
    (await request(app).post('/api/projects').set('Authorization', auth)
      .send({ code: 'X', name: 'Bad risk', risk_score: 150 })).status,
    400
  )
  assert.equal(
    (await request(app).post('/api/projects').set('Authorization', auth)
      .send({ code: 'X', name: 'Bad status', status: 'unknown' })).status,
    400
  )
  assert.equal(
    (await request(app).patch('/api/alerts/1').set('Authorization', auth).send({ is_read: 'yes' })).status,
    400
  )
  assert.equal(
    (await request(app).post('/api/ml/predict').set('Authorization', auth).send({ rr_progress_percent: 150 })).status,
    400
  )
  assert.equal(
    (await request(app).post('/api/ml/predict').set('Authorization', auth).send({ project_type: 'UnknownType' })).status,
    400
  )
  assert.equal(
    (await request(app).post('/api/ml/predict').set('Authorization', auth).send({ area_acquired_hectares: -5 })).status,
    400
  )
})

test('ML proxy forwards authenticated calls and mocks ML server', async () => {
  const auth = `Bearer ${viewerToken()}`
  const info = await request(app).get('/api/ml/info').set('Authorization', auth)
  assert.equal(info.status, 200)
  assert.match(info.body.echoUrl, /\/model\/info$/)

  const predict = await request(app).post('/api/ml/predict').set('Authorization', auth).send({ project_type: 'Highway' })
  assert.equal(predict.status, 200)
  assert.equal(predict.body.method, 'POST')
  assert.equal(predict.body.body.project_type, 'Highway')

  const health = await request(app).get('/api/ml/health')
  assert.equal(health.status, 200)
  assert.equal(health.body.status, 'healthy')

  global.fetch = async () => { throw new Error('connection refused') }
  const down = await request(app).get('/api/ml/health')
  assert.equal(down.status, 503)
})
