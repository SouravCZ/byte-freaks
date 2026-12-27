import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyDemoProjects } from './seed-projects.mjs'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const ENV_PATH = join(ROOT, 'backend', '.env')

function loadEnv() {
  const env = { ...process.env }
  if (existsSync(ENV_PATH)) {
    for (const line of readFileSync(ENV_PATH, 'utf8').split('\n')) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const idx = trimmed.indexOf('=')
      if (idx < 0) continue
      const key = trimmed.slice(0, idx).trim()
      const value = trimmed.slice(idx + 1).trim()
      if (!(key in env)) env[key] = value
    }
  }
  const host = env.PGHOST || 'localhost'
  const port = env.PGPORT || '5432'
  const database = env.PGDATABASE || 'parivekshan'
  const user = env.PGUSER || 'parivekshan'
  const args = ['-v', 'ON_ERROR_STOP=1', '-h', host, '-p', port, '-U', user, '-d', database]
  return { env, args }
}

const { env, args } = loadEnv()

const SQL_FILES = [
  'database/schema.sql',
  'database/ml_schema.sql',
  'database/seed.sql',
  'database/migrations/002_auth.sql',
  'database/migrations/003_ml_scoring.sql',
  'database/migrations/004_disable_legacy_users.sql',
  'database/migrations/005_blocks_view.sql',
]

for (const rel of SQL_FILES) {
  const file = join(ROOT, rel)
  console.log(`Applying ${rel}`)
  execFileSync('psql', [...args, '-f', file], { env, stdio: 'inherit' })
}

applyDemoProjects({ env, args, root: ROOT })

console.log('Seeding auth demo accounts (requires demo passwords in backend/.env)')
execFileSync('npm', ['run', 'seed:auth'], {
  cwd: join(ROOT, 'backend'),
  env,
  stdio: 'inherit',
  shell: process.platform === 'win32',
})

console.log('Bootstrap complete.')
