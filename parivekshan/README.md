# Parivekshan AI

[![CI](https://github.com/SouravCZ/byte-freaks/actions/workflows/ci.yml/badge.svg)](https://github.com/SouravCZ/byte-freaks/actions/workflows/ci.yml)

Predictive Land Acquisition Delay Monitoring platform. AI-powered decision support for District Collectorates and national infrastructure authorities.

> **Demo data:** All 66 project records and all ML metrics in this repository are **synthetic**. The project names, coordinates, compensation figures, risk scores, alerts, and predictions are illustrative sample data, not real land-acquisition records or validated risk assessments. See [docs/DATA.md](docs/DATA.md) for exact provenance, the state/district distribution, and how ML feature vectors are built.

## Architecture

```
parivekshan/
├── backend/          # Node.js + Express API (pg, JWT auth, dotenv)
│   └── src/
│       ├── server.js # entry point (fails fast without JWT_SECRET)
│       ├── app.js    # express app, CORS, routers
│       ├── db.js     # pg connection pool
│       ├── middleware/
│       │   ├── auth.js     # JWT verify, RBAC, district scoping
│       │   └── validate.js # request validation
│       ├── routes/
│       │   ├── auth.js # /api/auth/login
│       │   ├── api.js  # /api endpoints
│       │   └── ml.js   # /api/ml endpoints (proxy to Python ML server)
│       └── scripts/seed-auth.js # demo account seeder
├── frontend/         # React + Vite + Tailwind CSS + Recharts
│   └── src/
│       ├── lib/      # apiFetch (Bearer JWT), roleContext, permissions, scoping
│       ├── components/
│       └── pages/    # Portal, Login, Overview, Projects, ProjectDetail,
│                     # Analytics, MLProjects, Alerts, Users, AccessDenied, NotFound
├── database/
│   ├── schema.sql                 # core tables (blocks, projects, risk_drivers,
│   │                              # risk_history, alerts, users)
│   ├── ml_schema.sql              # ML-related tables
│   ├── seed.sql                   # minimal fallback: 16 blocks + 4 legacy users (0 projects)
│   └── migrations/002_auth.sql    # adds password_hash / district to users
├── scripts/bootstrap.mjs          # canonical bootstrap runner
├── scripts/seed-projects.mjs      # deterministic loader for the 66 demo projects
├── docs/DATA.md                   # data provenance, distribution, real vs synthetic
├── docs/MODEL_CARD.md             # model card backed by executed-script metrics
└── ml/                            # Python ML pipeline
    ├── src/
    │   ├── generate_dataset.py    # synthetic data generator (dev-only)
    │   ├── train.py               # XGBoost training script
    │   ├── predict.py             # prediction module
    │   ├── explain.py             # SHAP explanations
    │   ├── model_server.py        # FastAPI prediction server (port 8001)
    │   ├── retrain_pipeline.py    # gated candidate-dir retraining
    │   ├── scheduler.py           # opt-in periodic retrain scheduler
    │   ├── audit_labels.py        # deterministic label provenance audit
    │   ├── baselines.py           # majority / logistic / generating-rule baselines
    │   └── card_metrics.py        # per-class / confusion / SHAP report
    ├── tests/test_pipeline.py     # pytest suite
    └── models/                    # committed reproducible artifacts
```

## Prerequisites

- Node.js 18+
- PostgreSQL 14+ (local service running)
- Python 3.9+
- pip

## Database Setup

The schema requires the `pgcrypto` and `postgis` extensions. The easiest way to get Postgres + PostGIS is Docker Compose from `parivekshan/`:

```bash
docker compose up -d
docker compose exec db pg_isready -U parivekshan -d parivekshan
```

Alternatively, on a local PostgreSQL 14+ server with PostGIS installed, create the database and role once as a superuser:

```bash
psql -U postgres -h localhost -c "CREATE DATABASE parivekshan;"
psql -U postgres -h localhost -c "CREATE ROLE parivekshan LOGIN PASSWORD 'parivekshan';"
psql -U postgres -h localhost -c "GRANT ALL PRIVILEGES ON DATABASE parivekshan TO parivekshan;"
psql -U postgres -h localhost -d parivekshan -c "GRANT CREATE ON SCHEMA public TO parivekshan;"
```

Ensure `psql` is on your `PATH` (for example, `C:\Program Files\PostgreSQL\18\bin` on Windows) because `npm run bootstrap` invokes `psql` directly. Also install backend dependencies (`cd backend && npm ci`) before bootstrapping, since `npm run bootstrap` invokes `npm run seed:auth` inside `backend/`.

Copy `backend/.env.example` to `backend/.env` and set the required auth and scoping variables:
- `JWT_SECRET` — required for the backend to start
- `ADMIN_PASSWORD`, `DISTRICT_MAGISTRATE_PASSWORD`, `VIEWER_PASSWORD` — required by `npm run seed:auth` (and `npm run bootstrap`); if any are missing, seeding fails with an error
- `DISTRICT_OFFICER_DISTRICT` (and `VITE_DISTRICT_OFFICER_DISTRICT` in `frontend/.env`) — set to one of the seeded districts (`Delhi`, `Jammu and Kashmir`, `Meghalaya`) to see populated district-scoped data; the default `West Bengal` has no seeded projects.

Then run the **single canonical bootstrap command** from `parivekshan/`:

```bash
npm run bootstrap
```

This applies `database/schema.sql`, `database/ml_schema.sql`, `database/seed.sql`, and `database/migrations/002_auth.sql` through `005_blocks_view.sql`, loads the `66` deterministic synthetic demo projects via `scripts/seed-projects.mjs` from `frontend/public/demo_projects.csv` (22 each in Delhi, Jammu and Kashmir, and Meghalaya across 16 districts; see [docs/DATA.md](docs/DATA.md)), and runs `npm run seed:auth` (bcrypt-hashed demo accounts seeded from `backend/.env`).

The synthetic CSV generator and training path below are **dev-only** for reproducing committed ML artifacts, not the application's data bootstrap.

## Backend

```bash
cd backend
npm install
npm run dev        # starts on http://localhost:5000
```

Configuration (`backend/.env`, see `backend/.env.example`):

| Variable | Default | Description |
|---|---|---|
| `PGHOST` | localhost | PostgreSQL host |
| `PGPORT` | 5432 | PostgreSQL port |
| `PGDATABASE` | parivekshan | PostgreSQL database |
| `PGUSER` | parivekshan | PostgreSQL user |
| `PGPASSWORD` | parivekshan | PostgreSQL password |
| `PORT` | 5000 | Backend API port |
| `CORS_ORIGINS` | *(empty = deny all)* | Comma-separated allowed origins |
| `JWT_SECRET` | *(required)* | Secret used to sign JWTs |
| `JWT_EXPIRES_IN` | 8h | JWT lifetime |
| `ML_SERVER_URL` | http://127.0.0.1:8001 | ML model server URL |
| `ML_SHARED_SECRET` | _(unset)_ | Shared secret sent as `X-ML-Secret` between backend and ML server |
| `ENABLE_RETRAIN` | false | Enables admin-only retrain proxy |
| `DISTRICT_OFFICER_DISTRICT` | West Bengal | District scope for `district_magistrate` users |
| `ADMIN_PASSWORD`, `DISTRICT_MAGISTRATE_PASSWORD`, `VIEWER_PASSWORD` | *(empty)* | Demo account passwords for `npm run seed:auth` |

## Frontend

```bash
cd frontend
npm install
npm run dev        # starts on http://localhost:5173
```

Optional `frontend/.env` (see `frontend/.env.example`): `VITE_API_URL` (default `http://localhost:5000`) and `VITE_DISTRICT_OFFICER_DISTRICT` (default `West Bengal`). The frontend stores the JWT in `localStorage`, sends `Authorization: Bearer <token>` on every `/api/...` call, and clears the session on 401/403.

Routes:
- `/` — public landing portal
- `/login` — email/password credential login (verified against `/api/auth/login`)
- `/dashboard`, `/projects`, `/projects/:id`, `/analytics`, `/ml-projects`, `/alerts`, `/users` — JWT-protected, RBAC-guarded pages
- `/access-denied`, `*` — access denied and not found

## Auth and Roles

- Demo roles: `admin`, `district_magistrate`, `viewer`.
- `POST /api/auth/login` returns `{ token, user }`; rate-limited to 10 attempts per 15 minutes.
- All `/api` routes except `/api/health` and `/api/auth/login` require a valid `Bearer` JWT.
- `district_magistrate` reads are scoped to `DISTRICT_OFFICER_DISTRICT` via `districtScopeSql`.
- Write operations (`POST /api/projects`, `PATCH /api/alerts/:id`) are restricted to `admin` and `district_magistrate`; `/api/users`, `/api/ml/batch-predict`, and `/api/ml/retrain` require `admin`.

## API Endpoints

### Auth (`/api/auth`)

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/auth/login` | Validate credentials, return JWT |

### Core API (`/api`, requires Bearer JWT unless noted)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| GET | `/api/health` | public | DB connectivity check |
| GET | `/api/stats` | all roles | Dashboard KPIs (district-scoped for `district_magistrate`) |
| GET | `/api/projects` | all roles | List projects (`status`, `block` filters) |
| GET | `/api/projects/:id` | all roles | Project + drivers + history + alerts |
| POST | `/api/projects` | writers | Create project (validated) |
| GET | `/api/blocks` | all roles | List blocks |
| GET | `/api/alerts` | all roles | List alerts (`?unread=true`) |
| PATCH | `/api/alerts/:id` | writers | Mark alert read/unread |
| GET | `/api/users` | admin | List users |

### ML API (`/api/ml`, requires Bearer JWT unless noted)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| GET | `/api/ml/health` | public | ML server health check |
| GET | `/api/ml/info` | all roles | Model metadata and metrics |
| GET | `/api/ml/features` | all roles | Model feature list |
| POST | `/api/ml/predict` | all roles | Predict risk for a project (validated) |
| POST | `/api/ml/simulate` | all roles | Counterfactual simulation |
| POST | `/api/ml/batch-predict` | admin | Batch predict all projects (writes `ml_risk_score`, `ml_risk_category`, `ml_scored_at`; imputes missing DB features from training medians) |
| GET | `/api/ml/registry` | all roles | List model versions |
| POST | `/api/ml/retrain` | admin | Trigger gated retrain (also requires `ENABLE_RETRAIN=true`) |

### ML Model Server (Internal, `127.0.0.1:8001`)

The FastAPI ML server binds to `127.0.0.1:8001` by default (configurable via `ML_HOST` / `ML_PORT`) and is not called directly by the browser; the frontend routes all prediction requests through the authenticated backend proxy (`/api/ml/predict`). When `ML_SHARED_SECRET` is set on both services, the backend sends it as the `X-ML-Secret` header and the ML server rejects requests without a matching secret (`401`).

| Method | Endpoint | Description |
|---|---|---|
| GET | `/health` | Health check |
| POST | `/predict` | Predict risk category |
| POST | `/simulate` | Counterfactual simulation |
| GET | `/model/info` | Model metadata |
| GET | `/model/features` | Feature list |
| POST | `/batch-predict` | Batch predictions |

## ML Pipeline (dev-only artifact reproduction)

```bash
cd ml
pip install -r requirements.txt

cd src
python generate_dataset.py          # 1500 synthetic rows
python train.py                     # trains xgb_risk_synthetic_v2.joblib
ML_HOST=127.0.0.1 ML_SHARED_SECRET=your-secret python model_server.py   # uvicorn model_server:app --host 127.0.0.1 --port 8001
python audit_labels.py              # writes models/label_audit.json
python baselines.py                 # writes models/baseline_metrics.json
python card_metrics.py              # writes models/card_metrics.json
python retrain_pipeline.py          # gated candidate-dir retrain
python scheduler.py                 # disabled by default (opt-in only)
```

`ml/requirements.txt` includes `psycopg2-binary`. After `pip install -r requirements.txt`, `python train.py` also records a row in the `model_registry` table (creating it if needed) using the `PG*` settings in `backend/.env`. If `psycopg2` is not installed, PostgreSQL is unreachable, or `SKIP_DB_REGISTRY=1` is set, training prints an explicit `Database update skipped: ...` message and still writes all model artifacts locally.

Retraining is **gated**: `retrain_pipeline.py` trains into `models/candidate/`, evaluates the candidate and active model on the same fixed holdout, and promotes only when `RETRAIN_MIN_ACCURACY` (default `0.0`), `RETRAIN_MIN_IMPROVEMENT` (default `0.01`), and `RETRAIN_MAX_REGRESSION` (default `0.01`) are satisfied. Every attempt is appended to `models/retrain_log.jsonl`; the replaced active artifacts are archived under `models/archive/`. `scheduler.py` does nothing unless invoked with `--enabled` and both `ENABLE_SCHEDULER=true` and `ENABLE_RETRAIN=true`.

## Model Summary

Active artifact: `models/xgb_risk_synthetic_v2.joblib` (XGBoost multi-class classifier, 28 engineered features with `state` dropped, target classes `Low`, `Medium`, `High`, `Critical`; unseen categorical values are rejected with HTTP 422).

Trained on 1500 synthetic rows (1200 train / 300 stratified holdout, `random_state=42`): holdout accuracy `0.8600`, weighted F1 `0.8598`, 5-fold stratified CV accuracy `0.8827 ± 0.0122` (previous 29-feature model with `state`: `0.8600` accuracy, `0.8597` F1, `0.8787 ± 0.0128` CV). Labels are a deterministic function of the generating formula; logistic regression outperforms XGBoost on this synthetic data (holdout accuracy `0.8900`, CV `0.8867`).

Full per-class metrics, confusion matrix, SHAP top features, baselines, and limitations are in [docs/MODEL_CARD.md](docs/MODEL_CARD.md). **The model is not validated on real-world delay data**; the 66 demo projects (Delhi, Jammu and Kashmir, Meghalaya) use heuristic feature mapping and their scores are illustrative only. See [docs/DATA.md](docs/DATA.md).

## Tests and Lint

```bash
# Backend
cd backend && npm run lint && npm test

# Frontend
cd frontend && npm run lint && npm test && npm run build

# ML
cd ml && ruff check . && python -m pytest -q && python ../scripts/verify_artifacts.py
```

CI runs all four jobs (`backend`, `backend-integration` with `postgis/postgis:16-3.4`, `frontend`, and `ml`) on push and pull requests to `main` (`.github/workflows/ci.yml`).

## Security & Dependency Audit Notes

- **Backend (`npm audit --omit=dev`):** `0` runtime vulnerabilities.
- **Frontend (`npm audit --omit=dev`):** `0` runtime vulnerabilities after upgrading `react-router-dom` from `6.x` to `7.x` (which resolved the 2 `react-router` runtime advisories: open redirect / constructor injection / ReDoS).
- **Frontend dev-tooling (`npm audit`):** `8` remaining vulnerabilities (`3 moderate`, `2 high`, `3 critical`), all in dev/test-only packages (`@vitest/mocker`, `tinypool`, `vitest`, `esbuild`, `vite`, `vite-node`, `parse5`, `jsdom`) that are not bundled into production builds.
- **Planned upgrade path (do not use `npm audit fix --force`):** upgrade `vite` (`5.x` -> `8.x`), `vitest` (`2.x` -> `5.x`), and `jsdom` (`25.x` -> `29.x`) together in a dedicated tooling PR with full Vitest/Vite config verification.
