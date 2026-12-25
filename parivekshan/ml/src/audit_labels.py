"""Provenance audit of synthetic risk labels.

Inspects how risk_category is generated in generate_dataset.py and measures how
predictable the label is from the model feature matrix using simple models on the
same held-out split as train.py (DecisionTree depth 4, LogisticRegression, and the
active XGBoost model).

Usage:
    python audit_labels.py [path_to_dataset.csv]
"""

import csv
import json
import os
import sys

import joblib
import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, f1_score
from sklearn.model_selection import train_test_split
from sklearn.preprocessing import StandardScaler
from sklearn.tree import DecisionTreeClassifier

from train import TARGET_CLASSES, engineer_features, get_feature_columns

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
MODELS_DIR = os.path.join(SCRIPT_DIR, '..', '..', 'models')
DEFAULT_CSV = os.path.join(SCRIPT_DIR, '..', 'data', 'output', 'projects.csv')
ACTIVE_MODEL = os.path.join(MODELS_DIR, 'xgb_risk_synthetic_v2.joblib')


def describe_label_generation(generator_path):
    with open(generator_path, 'r', encoding='utf-8') as fh:
        lines = fh.readlines()
    formula = [l.strip() for l in lines if 'risk_score =' in l or 'risk_category =' in l or 'elif risk_score' in l or 'if risk_score' in l]
    return {
        'generator': os.path.basename(generator_path),
        'deterministic': True,
        'noise_added_at_label_assignment': False,
        'evidence': formula,
        'summary': (
            'risk_category is assigned by thresholding a deterministic risk_score computed '
            'from risk_factor (a hidden generator variable) plus total_stage_duration, '
            'dispute_duration_days, compensation_disbursed_pct, rr_progress_percent and '
            'pending_approvals_count. All of these except risk_factor are present in the CSV. '
            'risk_factor also drives the stage durations, dispute_duration, pending_approvals, '
            'compensation_disbursed_pct and rr_progress_percent, so the label is recoverable '
            'from the feature columns with little or no noise.'
        ),
    }


def reconstruct_generating_rule(df):
    """Reconstruct the exact generating rule using only CSV columns.

    total_stage_duration is observable; risk_factor is inferred from
    compensation_disbursed_pct because in generate_dataset.py:
        compensation_disbursed_pct = clip(1 - risk_factor + N(0, 0.2), 0, 1)
    so risk_factor ~= 1 - compensation_disbursed_pct (noisy proxy).
    """
    stage_cols = [
        'duration_proposed_to_scrutiny',
        'duration_scrutiny_to_notification',
        'duration_notification_to_declaration',
        'duration_declaration_to_award',
        'duration_award_to_compensation',
        'duration_compensation_to_possession',
        'duration_possession_to_closed',
    ]
    total_stage_duration = df[stage_cols].sum(axis=1)
    risk_factor_proxy = (1.0 - df['compensation_disbursed_pct']).clip(0.0, 1.0)
    score = (
        0.3 * risk_factor_proxy
        + 0.2 * (total_stage_duration / 800)
        + 0.15 * df['dispute_duration_days'] / 365
        + 0.15 * (1 - df['compensation_disbursed_pct'])
        + 0.1 * (1 - df['rr_progress_percent'] / 100)
        + 0.1 * (df['pending_approvals_count'] / 8)
    )
    score = score.clip(0.0, 1.0)
    pred = pd.cut(
        score,
        bins=[-np.inf, 0.25, 0.50, 0.75, np.inf],
        labels=TARGET_CLASSES,
    ).astype(str)
    return np.array([TARGET_CLASSES.index(c) for c in pred])


def main():
    csv_path = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_CSV
    df = pd.read_csv(csv_path)
    df, _ = engineer_features(df)
    feature_cols = get_feature_columns()
    X = df[feature_cols].fillna(0).values

    from sklearn.preprocessing import LabelEncoder
    target_le = LabelEncoder()
    target_le.classes_ = np.array(TARGET_CLASSES)
    y = target_le.transform(df['risk_category'])

    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=0.2, stratify=y, random_state=42
    )

    def evaluate(name, y_pred):
        return {
            'model': name,
            'accuracy': float(accuracy_score(y_test, y_pred)),
            'f1_weighted': float(f1_score(y_test, y_pred, average='weighted', zero_division=0)),
        }

    tree = DecisionTreeClassifier(max_depth=4, random_state=42)
    tree.fit(X_train, y_train)

    scaler = StandardScaler()
    X_train_scaled = scaler.fit_transform(X_train)
    X_test_scaled = scaler.transform(X_test)
    logreg = LogisticRegression(max_iter=2000, random_state=42)
    logreg.fit(X_train_scaled, y_train)

    results = [
        evaluate('decision_tree_depth4', tree.predict(X_test)),
        evaluate('logistic_regression', logreg.predict(X_test_scaled)),
    ]

    if os.path.exists(ACTIVE_MODEL):
        xgb_model = joblib.load(ACTIVE_MODEL)
        results.append(evaluate('xgb_active', xgb_model.predict(X_test)))
    else:
        print(f"Warning: active model not found at {ACTIVE_MODEL}")

    rule_pred_full = reconstruct_generating_rule(df)
    split_idx = np.arange(len(df))
    train_idx, test_idx = train_test_split(
        split_idx, test_size=0.2, stratify=y, random_state=42
    )
    results.append(evaluate('generating_rule_proxy', rule_pred_full[test_idx]))

    report = {
        'dataset': os.path.relpath(csv_path, os.path.join(SCRIPT_DIR, '..', '..')),
        'n_rows': int(len(df)),
        'n_train': int(X_train.shape[0]),
        'n_test': int(X_test.shape[0]),
        'n_features': int(X.shape[1]),
        'split': 'train_test_split(test_size=0.2, stratify=y, random_state=42)',
        'label_generation': describe_label_generation(
            os.path.join(SCRIPT_DIR, 'generate_dataset.py')
        ),
        'models': results,
    }

    out_path = os.path.join(MODELS_DIR, 'label_audit.json')
    with open(out_path, 'w', encoding='utf-8', newline='\n') as fh:
        json.dump(report, fh, indent=2)
        fh.write('\n')

    print(f"Label provenance: deterministic={report['label_generation']['deterministic']}, "
          f"label_noise={report['label_generation']['noise_added_at_label_assignment']}")
    for r in results:
        print(f"  {r['model']:<24} accuracy={r['accuracy']:.4f}  f1_weighted={r['f1_weighted']:.4f}")
    print(f"Saved {out_path}")


if __name__ == '__main__':
    main()
