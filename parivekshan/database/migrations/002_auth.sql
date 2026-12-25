-- Add password authentication and district scoping to users
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS district TEXT;

-- Align role constraint with the three demo roles plus legacy collectorate roles
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('admin','district_magistrate','viewer','collector','adm','bdo','lao'));

CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
