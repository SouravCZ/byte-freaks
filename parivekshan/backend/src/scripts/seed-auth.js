import 'dotenv/config'
import bcrypt from 'bcryptjs'
import { pool } from '../db.js'

const DEMO = [
  { email: 'admin@parivekshan.gov.in', name: 'Ministry Admin', role: 'admin', designation: 'Ministry Admin', department: 'MoRD', env: 'ADMIN_PASSWORD', district: null },
  { email: 'dm@parivekshan.gov.in', name: 'District Magistrate', role: 'district_magistrate', designation: 'District Magistrate & Collector', department: 'District Collectorate', env: 'DISTRICT_MAGISTRATE_PASSWORD', district: process.env.DISTRICT_OFFICER_DISTRICT || 'West Bengal' },
  { email: 'viewer@parivekshan.gov.in', name: 'Auditor / Viewer', role: 'viewer', designation: 'Public Auditor', department: 'Audit', env: 'VIEWER_PASSWORD', district: null },
]

async function main() {
  const missing = DEMO.filter((acc) => !process.env[acc.env]).map((acc) => acc.env)
  if (missing.length > 0) {
    console.error(`Error: missing required environment variable(s) for seed:auth: ${missing.join(', ')}`)
    console.error('Set them in backend/.env or your shell environment before running npm run seed:auth or npm run bootstrap.')
    process.exit(1)
  }

  for (const acc of DEMO) {
    const password = process.env[acc.env]
    const hash = await bcrypt.hash(password, 10)
    await pool.query(
      `INSERT INTO users (name, designation, department, email, role, district, password_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (email) DO UPDATE SET
         role = EXCLUDED.role,
         district = EXCLUDED.district,
         password_hash = EXCLUDED.password_hash,
         is_active = TRUE`,
      [acc.name, acc.designation, acc.department, acc.email, acc.role, acc.district, hash]
    )
    console.log(`Seeded ${acc.email} (${acc.role})`)
  }
  await pool.end()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
