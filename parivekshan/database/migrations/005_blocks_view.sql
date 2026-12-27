-- Documented SQL view normalizing the swapped `blocks` columns (`name` = district, `district` = state).
-- An in-place column rename on `blocks` is avoided because `districtScopeSql`, `api.js`, `seed.sql`,
-- `seed-projects.mjs`, and existing unit/integration/frontend contracts depend on `blocks.district`
-- holding the scoping value and `blocks.name` holding the sub-unit name.
CREATE OR REPLACE VIEW blocks_normalized AS
SELECT
    id,
    name AS district,
    district AS state,
    mouza_count,
    risk_score,
    created_at
FROM blocks;
