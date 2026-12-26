# Data Provenance — Parivekshan

This document states exactly what data is real, what is synthetic, where each dataset comes from, how it is loaded, and how ML feature vectors are built. All numbers below were verified against the committed files and a freshly bootstrapped database.

## Short answer

**Parivekshan is a synthetic demonstration project.** There is no real land-acquisition record, gazette notification, compensation ledger, dispute timeline, or validated delay outcome in the repository. State and district names correspond to real administrative divisions of India, and coordinates are approximate district-centre values with per-project jitter, but every project record and every ML metric is synthetic.

## The 66 demo projects

- Source file: `frontend/public/west_bengal_projects.csv` (also copied to `frontend/dist/west_bengal_projects.csv`). **The filename is misleading**: the file contains **66** projects across **Delhi**, **Jammu and Kashmir**, and **Meghalaya**, not West Bengal.
- Historical source: `new_states_mock_data.csv` (generated externally as mock data, previously in `~/Downloads`), imported by `backend/src/scripts/import-claude-synth.js` and merged into the frontend CSV in commit `3364628` (`Update model metrics and retrain pipeline with new data`). The committed CSV and the Downloads CSV have identical content apart from line endings.
- Current bootstrap source of truth: `scripts/seed-projects.mjs`, called by `scripts/bootstrap.mjs` (`npm run bootstrap` from `parivekshan/`). It reads `frontend/public/west_bengal_projects.csv` and deterministically inserts `16` blocks, `66` projects, `198` risk-driver rows (`3` per project), `792` risk-history snapshots (`12` per project), and `5` alerts for the highest-risk projects.
- Project IDs: `PA-6001` through `PA-6066`. All `66` rows have non-empty `latitude` and `longitude`; all `66` coordinate pairs are distinct.
- `database/seed.sql` is only a minimal static fallback: it inserts `16` blocks and `4` legacy users (`collector`, `adm`, `bdo`, `lao`) and **0 projects**. Its comment refers to `npm run seed:claude-synth`, which is not part of `npm run bootstrap`; canonical loading is now `scripts/seed-projects.mjs`.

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

**Schema quirk:** in `database/schema.sql`, `blocks.name` holds the **district** and `blocks.district` holds the **state**. `backend/src/routes/ml.js` aliases `b.name as state`, so the `state` field passed to `/api/ml/batch-predict` is actually the district name.

### How project fields are derived

- `risk_score`: deterministic band base plus delay-probability offset from the CSV (`Critical` base 90, `High` 75, `Medium` 55, `Low` 30; `base + (delay_probability - 0.5) * 40`, clamped to the band range and 0-100). Example: `PA-6001` (`High`, `delay_probability=0.48`) -> `74.00`.
- `status`: mapped from CSV status labels to the DB enum (`Proposed -> planned`, `Closed -> completed`, all others in between -> `active`).
- `latitude`, `longitude`: synthetic per-project jitter around approximate district-centre coordinates. They are not surveyed project-site locations and must not be treated as georeferenced legal boundaries.
- `risk_drivers`: three heuristic factors (`Approval Turnaround`, `Legal Dispute Burden`, `Documentation Gaps`, `Pending Approvals`, `R&R Outstanding`) derived from CSV numeric fields, ranked by computed impact percentage.
- `risk_history`: 12 monthly synthetic snapshots per project with deterministic jitter (`±6` points) around `risk_score`, plus 12 extra snapshots for the three highest-risk projects, historically seeded for trend charts.
- `alerts`: `5` records generated for the highest-risk projects with `risk_score >= 75`; severity is `critical` (>=90), `high` (>=80), or `moderate` otherwise.
- Demo auth accounts: `4` legacy users from `database/seed.sql` plus `3` role-based demo users seeded by `backend/scripts/seed-auth.mjs` (passwords supplied only via environment variables in `backend/.env`; never committed).

## ML training data and model

- Generator: `ml/src/generate_dataset.py` with seed `42` produces `ml/data/output/projects.csv` with **1500** rows and **1500** unique `project_id` values. **Synthetic only**; no real-world land-acquisition outcome data was used.
- Hidden `risk_factor` in `[0, 1]` biases stage durations, dispute duration, pending approvals, compensation disbursement, and R&R progress. `risk_score` is a weighted formula of those quantities; `risk_category` is assigned by fixed thresholds with **no noise**. Full formula, baselines, SHAP values, and limitations are in `docs/MODEL_CARD.md`.
- Class counts: `High: 559`, `Medium: 507`, `Low: 278`, `Critical: 156`.
- Split: `1200` train / `300` holdout (`test_size=0.2, stratify=y, random_state=42`); 5-fold stratified CV on all 1500 rows.
- Active artifact: `models/xgb_risk_synthetic_v2.joblib`, `29` features, `4` classes (`Low`, `Medium`, `High`, `Critical`), holdout accuracy `0.8600`, weighted F1 `0.8597`, 5-fold CV accuracy `0.8787 ± 0.0128`. Logistic regression scores `0.8800` holdout / `0.8840` CV, so the task is synthetic label recovery, not validated real-world delay prediction.
- Label-encoder vocabularies in `models/feature_meta.json` cover `10` synthetic states (`Andhra Pradesh`, `Gujarat`, `Karnataka`, `Madhya Pradesh`, `Maharashtra`, `Rajasthan`, `Tamil Nadu`, `Telangana`, `Uttar Pradesh`, `West Bengal`) and `6` project types. None of Delhi, Jammu and Kashmir, Meghalaya, or the 16 district names are in the state vocabulary. `ml/src/predict.py:124-127` encodes any unseen categorical value as `0` (the alphabetically first class), so state/district context is not meaningfully represented in predictions.

### Three ML scoring paths (all illustrative)

1. **Direct API** `POST /api/ml/predict` and `POST /api/ml/simulate` (`backend/src/routes/ml.js:62-76`): authenticated proxy to the ML server; caller supplies feature values. `validateProjectFeatures` only enforces object/array shape, not realistic values.
2. **Backend batch scoring** `POST /api/ml/batch-predict` (`backend/src/routes/ml.js:78-139`, admin only): reads `projects` joined to `blocks` and builds features heuristically from `risk_score`, `delay_days`, `mouzas_affected`, `project_type`, `status`, and `b.name as state` (actually district, fallback `'Maharashtra'`). Fixed constants: `dispute_type='none'`, `avg_approval_turnaround_days=20.0`, `cohort_benchmark_days=600`, `compensation_assessed_inr=500000`. Derived expressions: `area_acquired_hectares = mouzas_affected * 2.5 || 5.0`, `dispute_duration_days = delay_days || 0`, `pending_approvals_count = floor(risk_score / 25)`, `stakeholder_responsiveness_score = max(1, 10 - risk_score / 10)`, `compensation_disbursed_inr = 500000 * (1 - risk_score / 100)`, `compensation_disbursed_pct = 1 - risk_score / 100`, `affected_families = mouzas_affected * 8 || 50`, `displaced_families = floor(affected_families * 0.4)`, `rr_progress_percent = max(0, 100 - risk_score)`, `legal_dispute_flag = risk_score > 60 ? 1 : 0`, `documentation_complete = risk_score < 50 ? 1 : 0`, `rr_required = project_type === 'Resettlement' ? 1 : 0`. Results overwrite `projects.risk_score` and `risk_drivers`. These are heuristic mappings of seed data, not measurements from real stage durations or compensation records.
3. **Frontend `/ml-projects` page** (`frontend/src/pages/MLProjects.jsx:42-70`, `:85-99`): fetches `frontend/public/west_bengal_projects.csv` directly in the browser and maps CSV columns to 29 ML features via `projectToMLPayload` (with defaults such as `state: 'West Bengal'`, `area_acquired_hectares: 5`, `compensation_assessed_inr: 500000`, `cohort_benchmark_days: 450`, and per-stage duration defaults 25/55/75/60/65/55/50), then POSTs directly to the ML server `/predict` (bypasses backend authentication).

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
