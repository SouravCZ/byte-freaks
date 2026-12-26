import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const STATUS_MAP = {
  Proposed: 'planned',
  'Under Scrutiny': 'active',
  'Preliminary Notification Issued': 'active',
  'Declaration Issued': 'active',
  'Award Passed': 'active',
  'Possession Taken': 'active',
  'Compensation Disbursed': 'active',
  Closed: 'completed',
}

const RISK_BANDS = {
  Critical: { base: 90, min: 80, max: 100 },
  High: { base: 75, min: 60, max: 89 },
  Medium: { base: 55, min: 40, max: 74 },
  Low: { base: 30, min: 0, max: 44 },
}

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n))
const num = (v) => {
  const n = parseFloat(String(v ?? '').trim())
  return Number.isFinite(n) ? n : 0
}
const int = (v) => Math.round(num(v))
const q = (v) => "'" + String(v ?? '').replace(/'/g, "''") + "'"

function computeRiskScore(category, prob) {
  const band = RISK_BANDS[category] || RISK_BANDS.Medium
  return Math.round(clamp(band.base + (prob - 0.5) * 40, band.min, band.max))
}

function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++ }
        else inQuotes = false
      } else field += ch
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field); field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field); field = ''
      if (row.length > 1 || row[0]) rows.push(row)
      row = []
    } else {
      field += ch
    }
  }
  if (field.length || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

function deterministicJitter(code, m, range) {
  let h = 0
  const key = `${code}:${m}`
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 100000
  return (h % (2 * range + 1)) - range
}

export function buildProjectSeedSql(csvPath) {
  const rows = parseCsv(readFileSync(csvPath, 'utf8'))
  if (rows.length < 2) throw new Error(`Project seed CSV is empty: ${csvPath}`)
  const header = rows[0].map((h) => h.trim())
  const idx = Object.fromEntries(header.map((h, i) => [h, i]))
  const data = rows.slice(1)
  const col = (r, name) => (idx[name] != null ? (r[idx[name]] || '').trim() : '')

  const districts = []
  const seen = new Set()
  for (const r of data) {
    const district = col(r, 'district')
    const state = col(r, 'state')
    if (!district || seen.has(district)) continue
    seen.add(district)
    districts.push([district, state])
  }

  const projects = data
    .map((r) => {
      const code = col(r, 'case_id')
      if (!code) return null
      return {
        code,
        name: col(r, 'project_name'),
        district: col(r, 'district'),
        projectType: col(r, 'project_type') || 'Infrastructure',
        status: STATUS_MAP[col(r, 'status')] || 'active',
        riskScore: computeRiskScore(col(r, 'risk_category') || 'Medium', num(col(r, 'delay_probability'))),
        delayDays: int(col(r, 'delay_days')),
        leadTime: int(col(r, 'actual_total_duration_days')),
        families: int(col(r, 'affected_families')),
        startDate: col(r, 'start_date') || null,
        latitude: num(col(r, 'latitude')) || null,
        longitude: num(col(r, 'longitude')) || null,
        row: r,
      }
    })
    .filter(Boolean)

  const lines = []
  lines.push('BEGIN;')
  lines.push('TRUNCATE alerts, risk_history, risk_drivers, projects, blocks RESTART IDENTITY CASCADE;')
  lines.push(
    'INSERT INTO blocks (name, district, mouza_count, risk_score) VALUES ' +
    districts.map(([d, s]) => `(${q(d)}, ${q(s)}, 0, 0)`).join(', ') +
    ' ON CONFLICT (name) DO UPDATE SET district = EXCLUDED.district;'
  )
  lines.push('CREATE TEMP TABLE _seed_block_ids AS SELECT name, id FROM blocks;')
  lines.push(
    'INSERT INTO projects (code, name, block_id, project_type, status, risk_score, delay_days, lead_time_days, mouzas_affected, start_date, latitude, longitude) VALUES ' +
    projects.map((p) =>
      `(${q(p.code)}, ${q(p.name)}, (SELECT id FROM _seed_block_ids WHERE name = ${q(p.district)}), ` +
      `${q(p.projectType)}, ${q(p.status)}, ${p.riskScore}, ${p.delayDays}, ${p.leadTime}, ${p.families}, ` +
      `${p.startDate ? q(p.startDate) : 'NULL'}, ${p.latitude ?? 'NULL'}, ${p.longitude ?? 'NULL'})`
    ).join(', ') + ';'
  )

  const driverValues = []
  for (const p of projects) {
    const r = p.row
    const factors = []
    const push = (label, pct) => { if (pct > 0) factors.push([label, Math.min(pct, 100)]) }
    push('Approval Turnaround', num(col(r, 'avg_approval_turnaround_days')))
    push('Legal Dispute Burden', num(col(r, 'dispute_duration_days')) / 3.5)
    push('Documentation Gaps', 100 - num(col(r, 'stakeholder_responsiveness_score')))
    push('Pending Approvals', num(col(r, 'pending_approvals_count')) * 20)
    push('R&R Outstanding', 100 - num(col(r, 'rr_progress_percent')))
    factors.sort((a, b) => b[1] - a[1])
    factors.slice(0, 3).forEach(([factor, impact], i) => {
      driverValues.push(`((SELECT id FROM projects WHERE code = ${q(p.code)}), ${q(factor)}, ${Math.round(impact)}, ${i + 1})`)
    })
  }
  lines.push('INSERT INTO risk_drivers (project_id, factor, impact_pct, rank) VALUES ' + driverValues.join(', ') + ';')

  const historyValues = []
  for (const p of projects) {
    for (let m = 11; m >= 0; m--) {
      const score = clamp(p.riskScore + deterministicJitter(p.code, m, 6), 5, 100)
      historyValues.push(`((SELECT id FROM projects WHERE code = ${q(p.code)}), ${score}, CURRENT_DATE - INTERVAL '${m} months')`)
    }
  }
  lines.push('INSERT INTO risk_history (project_id, risk_score, recorded_on) VALUES ' + historyValues.join(', ') + ';')

  lines.push(`
    UPDATE blocks b SET
      risk_score = COALESCE((SELECT AVG(p.risk_score) FROM projects p WHERE p.block_id = b.id), 0),
      mouza_count = COALESCE((SELECT SUM(p.mouzas_affected) FROM projects p WHERE p.block_id = b.id), 0);
  `)

  const highRisk = projects.filter((p) => p.riskScore >= 75).sort((a, b) => b.riskScore - a.riskScore).slice(0, 5)
  const sevFor = (score) => (score >= 90 ? 'critical' : score >= 80 ? 'high' : 'moderate')
  const alertValues = highRisk.map((p) =>
    `((SELECT id FROM projects WHERE code = ${q(p.code)}), ${q(sevFor(p.riskScore))}, ` +
    `${q(`Delay Risk: ${p.name}`)}, ${q(`High delay-risk project (district-tracked). ${p.code} flagged for review.`)})`
  )
  if (alertValues.length) {
    lines.push('INSERT INTO alerts (project_id, severity, title, message) VALUES ' + alertValues.join(', ') + ';')
  }
  lines.push('COMMIT;')
  return lines.join('\n') + '\n'
}

export function applyDemoProjects({ env, args, root }) {
  const csvPath = join(root, 'frontend', 'public', 'west_bengal_projects.csv')
  const sql = buildProjectSeedSql(csvPath)
  console.log('Applying demo project seed (66 synthetic projects from frontend/public/west_bengal_projects.csv)')
  execFileSync('psql', [...args, '-q'], { env, input: sql, stdio: ['pipe', 'inherit', 'inherit'] })
}
