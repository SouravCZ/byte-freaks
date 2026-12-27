-- Add separate ML scoring columns so batch-predict never overwrites seed/manual risk_score
ALTER TABLE projects ADD COLUMN IF NOT EXISTS ml_risk_score NUMERIC(5, 2) CHECK (ml_risk_score BETWEEN 0 AND 100);
ALTER TABLE projects ADD COLUMN IF NOT EXISTS ml_risk_category TEXT CHECK (ml_risk_category IN ('Low', 'Medium', 'High', 'Critical'));
ALTER TABLE projects ADD COLUMN IF NOT EXISTS ml_scored_at TIMESTAMPTZ;
