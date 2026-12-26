# Progress

Changelog for the Parivekshan AI hardening work. Each numbered item corresponds to one focused commit.

## Phase 0 — Hygiene and reproducibility

1. `2678e4a` `chore: ignore and untrack build artifacts and env files`
   - Extended `.gitignore` for `dist/`, `node_modules/`, `.env`, caches, and generated ML artifacts; untracked previously committed build/env files.

2. `2d0c9bd` `chore: commit reproducible synthetic artifacts and add verification script`
   - Committed `ml/data/output/projects.csv` (1500 rows), `models/xgb_risk_synthetic_v2.joblib`, `models/label_encoders.joblib`, `models/feature_meta.json`, `models/model_metrics.json`, `models/shap_explainer.joblib`.
   - Added `scripts/verify_artifacts.py`; passes `ARTIFACT_VERIFICATION_OK` (`accuracy=0.86`, `f1_weighted=0.8597308263936398`, `n_features=29`, `n_train=1200`, `n_test=300`).

3. `ca3af2f` `refactor(ml): rename active model artifact to xgb_risk_synthetic_v2`
   - Renamed the active model file and updated all code, metadata, verification script, and README references.

4. `6c7e8a4` `fix(frontend): make district-officer district config-driven for West Bengal`
   - Replaced hard-coded `Delhi` in `frontend/src/lib/scoping.js` with `VITE_DISTRICT_OFFICER_DISTRICT || 'West Bengal'`; added `frontend/.env.example`.

## Phase 1 — Backend and frontend auth

5. `b8206a9` `security(backend): harden retrain endpoint with execFile, flag gate, admin auth and single-flight`
   - `POST /api/ml/retrain` now requires admin JWT, `ENABLE_RETRAIN=true`, uses `execFile` with `shell: false`, and a single-flight guard.

6. `adb927a` `security(backend): deny CORS by default, allow only CORS_ORIGINS`
   - Replaced wildcard CORS with an allowlist from `CORS_ORIGINS` (empty = deny all).

7. `71b1c9b` `feat(backend): server-side JWT auth, RBAC, district scoping and validation`
   - Added `database/migrations/002_auth.sql`, `backend/src/middleware/auth.js`, `backend/src/middleware/validate.js`, `backend/src/routes/auth.js`, `backend/src/scripts/seed-auth.js`.
   - `JWT_SECRET` required at startup; demo passwords env-only; roles `admin`, `district_magistrate`, `viewer`; bcrypt password checks; rate-limited login (10/15 min).
   - Protected `/api` routes with `requireAuth`, RBAC, `districtScopeSql`, and request validation.

8. `9b13136` `feat(frontend): JWT credential login and Bearer-authenticated API calls`
   - Added `frontend/src/lib/api.js`, `roleContext.jsx`, `permissions.js`, and `components/auth/LoginForm.jsx`.
   - Replaced demo/no-password login copy with real credential login; all pages use `apiFetch` with `Bearer` tokens; `Protected` checks token; `npm run build` passes (chunk-size warning only).

## Phase 2 — ML credibility

9. `b650b6b` `anomaly(ml): audit deterministic label generation vs tree, logistic and XGBoost`
   - Added `ml/src/audit_labels.py`, saved `models/label_audit.json`: `deterministic=True`, `label_noise=False`; decision tree (depth 4) `0.7767`, logistic regression `0.8800`, XGBoost `0.8600`, generating-rule proxy `0.8333` holdout accuracy.

10. `bb092de` `anomaly(ml): add majority, logistic and generating-rule baselines`
    - Added `ml/src/baselines.py`, saved `models/baseline_metrics.json` on the same stratified split and 5-fold CV as XGBoost: majority `0.3733` holdout/CV accuracy, logistic `0.8800` holdout / `0.8840` CV, generating-rule proxy `0.8333` holdout / `0.8227` CV, XGBoost `0.8600` holdout / `0.8787` CV.

11. `33c0837` `docs(ml): add MODEL_CARD.md backed by script-produced metrics`
    - Added `ml/src/card_metrics.py`, `models/card_metrics.json`, and `docs/MODEL_CARD.md` with data provenance, split/CV method, XGBoost and baseline metrics, per-class precision/recall, confusion matrix, SHAP top features, and explicit limitations (synthetic training data, 66 West Bengal projects use heuristic feature mapping so scores are illustrative, no real-world validation yet, and what real validation would require).
    - States plainly that logistic regression beats XGBoost on this synthetic data.

12. `fde9043` `anomaly(ml): gate retrain promotion into candidate dir with thresholds and audit log`
    - `ml/src/retrain_pipeline.py` trains into `models/candidate/`, compares candidate vs active on a fixed holdout, promotes only when `RETRAIN_MIN_ACCURACY`, `RETRAIN_MIN_IMPROVEMENT`, and `RETRAIN_MAX_REGRESSION` pass, archives replaced artifacts to `models/archive/`, and logs every attempt to `models/retrain_log.jsonl`.
    - `ml/src/scheduler.py` gated behind `--enabled`, `ENABLE_SCHEDULER=true`, and `ENABLE_RETRAIN=true`.
    - Verified `python retrain_pipeline.py` rejects the identical-data candidate (`accuracy 0.8600`, gain `+0.0000`); active model unchanged.

13. `8071bf4` `chore: make schema+seed bootstrap the single canonical command`
    - Added `parivekshan/package.json` (`npm run bootstrap`) and `parivekshan/scripts/bootstrap.mjs` applying `schema.sql`, `ml_schema.sql`, `seed.sql`, `002_auth.sql`, and `npm run seed:auth`.
    - README marks synthetic CSV generation/training as dev-only for ML artifact reproduction.

## Phase 3 — Tests, CI and docs

14. `362682b` `test(backend): add supertest auth/RBAC/scoping/validation/proxy suite and ESLint`
    - Added `backend/test/api.test.js` (7 supertest/node:test cases) and `backend/eslint.config.js`.
    - Verified `npm test` (7 pass) and `npm run lint` (pass).

15. `98cdee6` `test(ml): add pytest suite and ruff config`
    - Added `ml/tests/test_pipeline.py`, `ml/pyproject.toml`, and dev requirements (`httpx`, `pytest`, `ruff`).
    - Verified `python -m pytest -q` (4 pass) and `ruff check .` (All checks passed).

16. `a70100c` `test(frontend): add ESLint and Vitest login and protected-route suite`
    - Added `frontend/eslint.config.js`, `frontend/src/components/auth/LoginForm.test.jsx`, `frontend/src/App.test.jsx`; added `lint` and `test` scripts; exported `Protected` from `App.jsx`; fixed 8 pre-existing unused-var lint errors without changing behavior.
    - Verified `npm run lint` (pass), `npm test` (4 pass), and `npm run build` (pass, chunk-size warning only).

17. `eb98948` `ci: add backend, frontend and ML workflow with README badge`
    - Added `.github/workflows/ci.yml` running backend lint/test, frontend lint/test/build, and ML ruff/pytest/artifact verification on push and PR to `main`; added CI badge to `parivekshan/README.md`.

18. `5027c14` `docs: rewrite README to match current auth, bootstrap, routes and gated retraining`
    - Updated architecture, setup, env vars, routes, auth/roles, gated retraining, model summary, limitations, and test commands to match the current app.

20. `d42a848` `docs(frontend): replace fabricated portal stats with synthetic model facts`
    - Removed invented real-world metrics (`32%` delay reduction, `94.8%` accuracy, `12,500+` projects, `₹1.8 Lakh Cr`, `42 districts`, corridor lengths) from `Portal.jsx`; replaced with committed synthetic model facts (`86.0%` holdout accuracy, `1,500` synthetic rows, `300` holdout rows, `29` features, `4` risk bands) and labeled dashboard/use-case visuals as illustrative.

21. `d9d222b` `fix(ci): verify artifacts via parivekshan/scripts path` + `v1.0.0`
    - Corrected the CI and README artifact-verification path to `../scripts/verify_artifacts.py` from `ml/`.
    - Tagged `v1.0.0` after final verification: backend lint + 7 tests pass, frontend lint + 4 tests + build pass, ML ruff + 4 pytest tests + artifact verification pass.
