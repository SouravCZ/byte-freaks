# Model Card — XGBoost Delay-Risk Classifier (`xgb_risk_synthetic_v2`)

All numbers below are produced by scripts in `ml/src/` and stored as JSON in `models/`.
To regenerate: `cd ml/src && python train.py && python audit_labels.py && python baselines.py && python card_metrics.py`.

## Data source

- **Synthetic only.** `ml/src/generate_dataset.py` (seed `42`) produces `ml/data/output/projects.csv` with **1500** rows and 1500/1500 unique `project_id` values.
- No real-world land-acquisition outcome data was used to train or validate this model.
- Class distribution in the CSV: `High: 559`, `Medium: 507`, `Low: 278`, `Critical: 156`.

## How labels are generated (provenance audit)

`generate_dataset.py` draws a hidden `risk_factor` in `[0, 1]` per project and uses it to bias stage durations, dispute duration, pending approvals, compensation disbursement percentage and R&R progress. It then computes:

```
risk_score = 0.3*risk_factor
           + 0.2*(total_stage_duration/800)
           + 0.15*dispute_duration_days/365
           + 0.15*(1 - compensation_disbursed_pct)
           + 0.1*(1 - rr_progress_percent/100)
           + 0.1*(pending_approvals_count/8)
```

`risk_category` is assigned by thresholds: `<0.25 Low`, `<0.50 Medium`, `<0.75 High`, else `Critical`. **No noise is added at label assignment.** The label is a deterministic function of `risk_factor` and five quantities that are also observed as features; because `risk_factor` drives those features, the label is effectively a deterministic (near-noise-free) function of the feature columns. See `models/label_audit.json`.

Measured on the same 80/20 stratified holdout (`test_size=0.2, stratify=y, random_state=42`):

| Model | Accuracy | Weighted F1 |
|---|---:|---:|
| Decision tree (depth 4) | 0.7767 | 0.7721 |
| Logistic regression | 0.8800 | 0.8796 |
| Reconstructed generating-rule proxy | 0.8333 | 0.8332 |
| XGBoost (active, 28 features, `state` dropped) | 0.8600 | 0.8598 |
| XGBoost (previous, 29 features with `state`) | 0.8600 | 0.8597 |

**Plain statement:** a linear logistic regression matches or exceeds the deployed XGBoost model on this synthetic dataset (0.8800 vs 0.8600 accuracy). The generating-rule proxy, which reconstructs the formula using `1 - compensation_disbursed_pct` as a noisy stand-in for the hidden `risk_factor`, reaches 0.8333 accuracy. This confirms the task is label recovery from a synthetic formula, not genuine delay prediction.

## Features

28 engineered features (`models/feature_meta.json`; `state_enc` dropped after confirming `state` is uniform random in `generate_dataset.py` with zero predictive signal):
- 7 stage durations (`duration_proposed_to_scrutiny` … `duration_possession_to_closed`)
- 7 operational (`area_acquired_hectares`, `dispute_duration_days`, `pending_approvals_count`, `avg_approval_turnaround_days`, `stakeholder_responsiveness_score`, `compensation_assessed_inr`, `compensation_disbursed_inr`)
- 5 compensation/family (`compensation_disbursed_pct`, `affected_families`, `displaced_families`, `rr_progress_percent`, `cohort_benchmark_days`)
- 3 derived (`total_stage_duration`, `compensation_gap_pct`, `displaced_ratio`)
- 3 boolean-as-int (`legal_dispute_int`, `documentation_int`, `rr_required_int`)
- 3 label-encoded categoricals (`project_type_enc`, `status_enc`, `dispute_type_enc`); unseen values are rejected with HTTP 422 listing allowed values.

Leakage columns `delay_days`, `delay_ratio`, `actual_total_duration_days`, `delay_probability` are excluded.

## Split and cross-validation

- Holdout: `train_test_split(X, y, test_size=0.2, stratify=y, random_state=42)` → **1200 train / 300 test**.
- CV: `StratifiedKFold(n_splits=5, shuffle=True, random_state=42)` on all 1500 rows.
- Class weights: `compute_sample_weight('balanced', y_train)` for XGBoost.

## XGBoost metrics (`models/model_metrics.json`)

| Metric | Value |
|---|---:|
| Holdout accuracy | 0.8600 |
| Holdout weighted precision | 0.8610 |
| Holdout weighted recall | 0.8600 |
| Holdout weighted F1 | 0.8598 (was 0.8597) |
| Majority-class baseline accuracy | 0.3733 |
| 5-fold CV accuracy | 0.8827 ± 0.0122 (was 0.8787 ± 0.0128) |

### Per-class precision / recall / F1 (`models/card_metrics.json`)

| Class | Precision | Recall | F1 | Support |
|---|---:|---:|---:|---:|
| Low | 0.8793 | 0.9107 | 0.8947 | 56 |
| Medium | 0.8925 | 0.8218 | 0.8557 | 101 |
| High | 0.8475 | 0.8929 | 0.8696 | 112 |
| Critical | 0.7742 | 0.7742 | 0.7742 | 31 |

### Confusion matrix (rows = true, columns = predicted; order Low, Medium, High, Critical)

```
[[51,  5,  0,  0],
 [ 7, 83, 11,  0],
 [ 0,  5, 100, 7],
 [ 0,  0,  7, 24]]
```

Critical is the weakest class (F1 0.7742; 7 of 31 Critical projects predicted as High).

## Baselines (`models/baseline_metrics.json`)

| Model | Holdout accuracy | Holdout weighted F1 | 5-fold CV accuracy | 5-fold CV weighted F1 |
|---|---:|---:|---:|---:|
| Majority class | 0.3733 | 0.2030 | 0.3733 | 0.2030 |
| Logistic regression | 0.8800 | 0.8796 | 0.8840 | 0.8837 |
| Generating-rule proxy | 0.8333 | 0.8332 | 0.8227 | 0.8231 |
| XGBoost (active, 28 features) | 0.8600 | 0.8598 | 0.8827 | — |
| XGBoost (previous, 29 features) | 0.8600 | 0.8597 | 0.8787 | — |

**If baselines match or beat XGBoost, state that plainly:** logistic regression beats XGBoost on both the holdout (0.8800 vs 0.8600) and 5-fold CV accuracy (0.8840 vs 0.8787). There is no evidence that gradient boosting adds value over a linear model on this synthetic data.

## SHAP top features (`models/card_metrics.json`)

Mean |SHAP| across 200 held-out rows (TreeExplainer over the 4-class output):

| Rank | Feature | Mean abs SHAP |
|---:|---|---:|
| 1 | `rr_progress_percent` | 1.0712 |
| 2 | `dispute_duration_days` | 0.6526 |
| 3 | `compensation_disbursed_pct` | 0.6083 |
| 4 | `compensation_gap_pct` | 0.5121 |
| 5 | `pending_approvals_count` | 0.4916 |
| 6 | `total_stage_duration` | 0.4222 |
| 7 | `duration_declaration_to_award` | 0.1039 |
| 8 | `duration_award_to_compensation` | 0.0968 |
| 9 | `compensation_disbursed_inr` | 0.0778 |
| 10 | `duration_scrutiny_to_notification` | 0.0711 |

These are the exact variables that appear in the synthetic `risk_score` formula, which is consistent with label recovery rather than causal discovery.

## Limitations

- **Synthetic training data only.** All reported metrics measure recovery of a synthetic formula, not predictive skill on real land-acquisition delays.
- **The 66 demo projects** in `frontend/public/west_bengal_projects.csv` (Delhi, Jammu and Kashmir, Meghalaya — misleadingly named) have no DB columns for stage durations, compensation disbursement, or dispute histories; `POST /api/ml/batch-predict` maps the DB columns that exist (`project_type`, `status`, `b.district`, `mouzas_affected`) and imputes missing features from training-set medians (`models/feature_meta.json`), writing to `ml_risk_score`, `ml_risk_category`, and `ml_scored_at` without overwriting `risk_score`. `/ml-projects` maps CSV columns directly (`frontend/src/pages/MLProjects.jsx`). Their predicted scores and SHAP drivers are **illustrative sample data**, not validated risk assessments. See `docs/DATA.md`.
- **No real-world validation yet.** No held-out genuine project outcomes, temporal split, or geographic out-of-distribution test has been performed.
- **What real validation would require:** a labelled dataset of actual projects with recorded gazette-stage timestamps, compensation disbursement records, dispute/legal timelines and observed delay outcomes; a time-based or district-held-out split to test generalization; leakage checks against post-outcome fields; calibration and per-district/per-class error analysis (especially Critical recall); and comparison against operational baselines on that real data.
