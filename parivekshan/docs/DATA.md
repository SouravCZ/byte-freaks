# Data Provenance — Parivekshan

This document states exactly what data is real, what is synthetic, where each dataset comes from, how it is loaded, and how ML feature vectors are built. All numbers below were verified against the committed files and a freshly bootstrapped database.

## Short answer

**Parivekshan is a synthetic demonstration project.** There is no real land-acquisition record, gazette notification, compensation ledger, dispute timeline, or validated delay outcome in the repository. State and district names correspond to real administrative divisions of India, and coordinates are approximate district-centre values with per-project jitter, but every project record and every ML metric is synthetic.

## The 66 demo projects

- Source file: `frontend/public/demo_projects.csv` (renamed from `west_bengal_projects.csv`; also copied to `frontend/dist/demo_projects.csv` on build). It contains **66** synthetic projects across **Delhi**, **Jammu and Kashmir**, and **Meghalaya**.
- Historical source: `new_states_mock_data.csv` (generated externally as mock data, previously in `~/Downloads`), imported by `backend/src/scripts/import-claude-synth.js` and merged into the frontend CSV in commit `3364628` (`Update model metrics and retrain pipeline with new data`). The committed CSV and the Downloads CSV have identical content apart from line endings.
- Current bootstrap source of truth: `scripts/seed-projects.mjs`, called by `scripts/bootstrap.mjs` (`npm run bootstrap` from `parivekshan/`). It reads `frontend/public/demo_projects.csv` and deterministically inserts `16` blocks, `66` projects, `198` risk-driver rows (`3` per project), `792` risk-history snapshots (`12` per project), and `5` alerts for the highest-risk projects.
- Project IDs: `PA-6001` through `PA-6066`. All `66` rows have non-empty `latitude` and `longitude`; all `66` coordinate pairs are distinct.
- `database/seed.sql` is only a minimal static fallback: it inserts `16` blocks and **0 projects** (the `4` legacy user rows `collector`, `adm`, `bdo`, `lao` were removed and `database/migrations/004_disable_legacy_users.sql` disables any existing legacy rows). Canonical loading is `scripts/seed-projects.mjs`.

### Exact distribution after `npm run bootstrap`

| State | District | Projects |
|---|---|---:|
| Delhi | East Delhi | 4 |
| Delhi | New Delhi | 4 |
| Delhi | North Delhi | 4 |
| Delhi | South Delhi | 7 |
| Delhi | West Delhi | 3 |
| **Delhi** | **5 districts** | **22** |
| Jammu and Kashmir | Anantnag | 3 |
| Jammu and Kashmir | Baramulla | 4 |
| Jammu and Kashmir | Jammu | 5 |
| Jammu and Kashmir | Kathua | 3 |
| Jammu and Kashmir | Srinagar | 3 |
| Jammu and Kashmir | Udhampur | 4 |
| **Jammu and Kashmir** | **6 districts** | **22** |
| Meghalaya | East Khasi Hills | 8 |
| Meghalaya | Jaintia Hills | 3 |
| Meghalaya | Ri-Bhoi | 6 |
| Meghalaya | South West Khasi Hills | 1 |
| Meghalaya | West Garo Hills | 4 |
| **Meghalaya** | **5 districts** | **22** |
| **Total** | **16 districts** | **66** |

Verified SQL:

```sql
SELECT b.district AS state, b.name AS district, count(p.id) AS projects
FROM blocks b JOIN projects p ON p.block_id = b.id
GROUP BY 1, 2 ORDER BY 1, 2;
```

**Schema quirk & normalized view:** in `database/schema.sql`, `blocks.name` holds the **district** and `blocks.district` holds the **state**. An in-place column rename on `blocks` is too risky because `districtScopeSql`, `api.js`, `seed.sql`, `seed-projects.mjs`, and existing unit/integration/frontend contracts depend on `blocks.district` holding the scoping value. Instead, `database/migrations/005_blocks_view.sql` provides a documented SQL view `blocks_normalized (id, district, state, mouza_count, risk_score, created_at)` for unambiguous queries.

### How project fields are derived

- `risk_score`: deterministic band base plus delay-probability offset from the CSV (`Critical` base 90, `High` 75, `Medium` 55, `Low` 30; `base + (delay_probability - 0.5) * 40`, clamped to the band range and 0-100). Example: `PA-6001` (`High`, `delay_probability=0.48`) -> `74.00`.
- `status`: mapped from CSV status labels to the DB enum (`Proposed -> planned`, `Closed -> completed`, all others in between -> `active`).
- `latitude`, `longitude`: synthetic per-project jitter around approximate district-centre coordinates. They are not surveyed project-site locations and must not be treated as georeferenced legal boundaries.
- `risk_drivers`: three heuristic factors (`Approval Turnaround`, `Legal Dispute Burden`, `Documentation Gaps`, `Pending Approvals`, `R&R Outstanding`) derived from CSV numeric fields, ranked by computed impact percentage.
- `risk_history`: 12 monthly synthetic snapshots per project with deterministic jitter (`±6` points) around `risk_score`, plus 12 extra snapshots for the three highest-risk projects, historically seeded for trend charts.
- `alerts`: `5` records generated for the highest-risk projects with `risk_score >= 75`; severity is `critical` (>=90), `high` (>=80), or `moderate` otherwise.
- Demo auth accounts: `3` role-based demo users (`admin`, `district_magistrate`, `viewer`) seeded by `backend/src/scripts/seed-auth.js` (passwords supplied only via environment variables in `backend/.env`; never committed). Legacy `seed.sql` roles (`collector`, `adm`, `bdo`, `lao`) have no credentials and cannot authenticate.

## ML training data and model

- Generator: `ml/src/generate_dataset.py` with seed `42` produces `ml/data/output/projects.csv` with **1500** rows and **1500** unique `project_id` values. **Synthetic only**; no real-world land-acquisition outcome data was used.
- Hidden `risk_factor` in `[0, 1]` biases stage durations, dispute duration, pending approvals, compensation disbursement, and R&R progress. `risk_score` is a weighted formula of those quantities; `risk_category` is assigned by fixed thresholds with **no noise**. Full formula, baselines, SHAP values, and limitations are in `docs/MODEL_CARD.md`.
- Class counts: `High: 559`, `Medium: 507`, `Low: 278`, `Critical: 156`.
- Split: `1200` train / `300` holdout (`test_size=0.2, stratify=y, random_state=42`); 5-fold stratified CV on all 1500 rows.
- Active artifact: `models/xgb_risk_synthetic_v2.joblib`, `28` features (`state` dropped as pure uniform noise; previously `29` features), `4` classes (`Low`, `Medium`, `High`, `Critical`), holdout accuracy `0.8600` (old `0.8600`), weighted F1 `0.8598` (old `0.8597`), 5-fold CV accuracy `0.8827 ± 0.0122` (old `0.8787 ± 0.0128`). Logistic regression scores `0.8800` holdout / `0.8840` CV, so the task is synthetic label recovery, not validated real-world delay prediction.
- Label-encoder vocabularies in `models/feature_meta.json` cover `project_type` (`6` classes), `status` (`4` classes), and `dispute_type` (`6` classes). `ml/src/predict.py` rejects unseen categorical values with a `ValueError` (HTTP `422` listing allowed values) instead of silently encoding them as `0`. `POST /api/ml/batch-predict` imputes out-of-vocabulary `project_type` values to the training mode (`Power Line`) and records `project_type` in `imputed_features`.

### Three ML scoring paths (all illustrative)

1. **Direct API** `POST /api/ml/predict` and `POST /api/ml/simulate` (`backend/src/routes/ml.js`): authenticated proxy to the ML server; `validateProjectFeatures` enforces enum values (`project_type`, `status`, `dispute_type`) and numeric ranges (returning `400` on violations), and the ML server's Pydantic `ProjectFeatures` schema enforces the same ranges and enums (`422` on violations).
2. **Backend batch scoring** `POST /api/ml/batch-predict` (`backend/src/routes/ml.js`, admin only): reads `projects` joined to `blocks` and maps only the DB columns that actually exist (`project_type`, `status`, `b.district` as `state`, `mouzas_affected` as `affected_families`, and `rr_required = project_type === 'Resettlement' ? 1 : 0`) without reading `projects.risk_score`. Any feature without a DB column (all 7 stage durations, `area_acquired_hectares`, `dispute_duration_days`, `pending_approvals_count`, `avg_approval_turnaround_days`, `stakeholder_responsiveness_score`, `compensation_assessed_inr`, `compensation_disbursed_inr`, `compensation_disbursed_pct`, `displaced_families`, `rr_progress_percent`, `cohort_benchmark_days`, `legal_dispute_flag`, `documentation_complete`, and `dispute_type='none'`) is imputed from the training-set medians in `models/feature_meta.json` (`feature_medians`), and the response records `imputed_features`. Predictions are written to `projects.ml_risk_score`, `projects.ml_risk_category`, and `projects.ml_scored_at` (plus `risk_drivers`), leaving the seeded `projects.risk_score` untouched.
3. **Frontend `/ml-projects` page** (`frontend/src/pages/MLProjects.jsx`): fetches `frontend/public/demo_projects.csv` and maps CSV columns to 28 ML features via `projectToMLPayload` (mapping CSV `status` and `project_type` to the trained vocabulary, with per-stage duration defaults 25/55/75/60/65/55/50), then POSTs through the authenticated backend proxy `/api/ml/predict` (`apiFetch`) rather than calling the ML server directly.

## Real vs synthetic

| Component | Real | Synthetic / illustrative |
|---|---|---|
| Code & schema | Express API, React frontend, FastAPI ML server, PostgreSQL schema, `pgcrypto`, PostGIS geometry trigger, RBAC/JWT | — |
| Geography | Real administrative names for 3 states and 16 districts; approximate district-centre coordinates | 66 jittered project coordinates, no surveyed site locations or legal boundaries |
| 66 project records (`PA-6001`..`PA-6066`) | — | All fields: names, agencies, status, stage/lead times, `delay_days`, `risk_score`, `risk_category`, `delay_probability`, compensation/family counts, coordinates |
| `blocks`, `risk_drivers`, `risk_history`, `alerts`, demo `users` | — | All rows generated by `scripts/seed-projects.mjs` / `database/seed.sql` / `backend/scripts/seed-auth.mjs` |
| ML training CSV and model | — | `ml/data/output/projects.csv` (1500 rows, seed 42), `models/xgb_risk_synthetic_v2.joblib`, all metrics, SHAP values, and `/predict` or `/batch-predict` outputs |

## Reproducing

From `parivekshan/` with Docker Compose (`postgis/postgis:16-3.4`) running and `psql` on PATH:

```bash
npm run bootstrap
```

This applies `database/schema.sql`, `database/ml_schema.sql`, `database/seed.sql`, `database/migrations/002_auth.sql`, then `scripts/seed-projects.mjs` (the 66 demo projects), then `backend/scripts/seed-auth.mjs` (demo accounts; requires demo passwords in `backend/.env`). Running it again is idempotent: `seed-projects.mjs` truncates and reloads the synthetic project tables deterministically. See `README.md` for environment variables and local-Postgres alternatives.
