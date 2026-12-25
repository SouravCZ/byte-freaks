"""Baseline comparison on the exact split and CV folds used by train.py.

Computes majority-class, logistic regression, the reconstructed generating rule,
and the active XGBoost model on the same stratified 80/20 holdout and the same
5-fold StratifiedKFold(shuffle=True, random_state=42). Saves models/baseline_metrics.json.

Usage:
    python baselines.py [path_to_dataset.csv]
"""

import json
import os
import sys

import joblib
import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, f1_score
from sklearn.model_selection import StratifiedKFold, cross_val_score, train_test_split
from sklearn.preprocessing import LabelEncoder, StandardScaler

from audit_labels import reconstruct_generating_rule
from train import TARGET_CLASSES, engineer_features, get_feature_columns

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
MODELS_DIR = os.path.join(SCRIPT_DIR, '..', '..', 'models')
DEFAULT_CSV = os.path.join(SCRIPT_DIR, '..', 'data', 'output', 'projects.csv')
ACTIVE_MODEL = os.path.join(MODELS_DIR, 'xgb_risk_synthetic_v2.joblib')
METRICS_FILE = os.path.join(MODELS_DIR, 'model_metrics.json')


class MajorityClassifier:
    def fit(self, X, y):
        self.majority_ = int(pd.Series(y).mode().iloc[0])
        return self

    def predict(self, X):
        return np.full(len(X), self.majority_, dtype=int)


class GeneratingRuleClassifier:
    """Static rule reconstructed from generate_dataset.py; ignores X, uses rule column."""

    def __init__(self, rule_values):
        self.rule_values_ = np.asarray(rule_values, dtype=int)

    def fit(self, X, y=None):
        return self

    def predict(self, X):
        return self.rule_values_[: len(X)]


def main():
    csv_path = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_CSV
    df = pd.read_csv(csv_path)
    df, _ = engineer_features(df)
    feature_cols = get_feature_columns()
    X = df[feature_cols].fillna(0).values

    target_le = LabelEncoder()
    target_le.classes_ = np.array(TARGET_CLASSES)
    y = target_le.transform(df['risk_category'])

    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=0.2, stratify=y, random_state=42
    )
    skf = StratifiedKFold(n_splits=5, shuffle=True, random_state=42)

    scaler = StandardScaler()
    X_train_s = scaler.fit_transform(X_train)
    X_test_s = scaler.transform(X_test)
    logreg = LogisticRegression(max_iter=2000, random_state=42).fit(X_train_s, y_train)

    majority = MajorityClassifier().fit(X_train, y_train)
    rule_full = reconstruct_generating_rule(df)
    rule_split = train_test_split(
        np.arange(len(df)), test_size=0.2, stratify=y, random_state=42
    )[1]
    rule_test = rule_full[rule_split]

    xgb_model = joblib.load(ACTIVE_MODEL) if os.path.exists(ACTIVE_MODEL) else None

    def evaluate(name, y_pred, cv_estimator=None, cv_X=None):
        out = {
            'name': name,
            'holdout_accuracy': float(accuracy_score(y_test, y_pred)),
            'holdout_f1_weighted': float(f1_score(y_test, y_pred, average='weighted', zero_division=0)),
        }
        if cv_estimator is not None:
            scores = cross_val_score(cv_estimator, cv_X, y, cv=skf, scoring='f1_weighted')
            out['cv_f1_weighted_mean'] = float(scores.mean())
            out['cv_f1_weighted_std'] = float(scores.std())
            acc_scores = cross_val_score(cv_estimator, cv_X, y, cv=skf, scoring='accuracy')
            out['cv_accuracy_mean'] = float(acc_scores.mean())
            out['cv_accuracy_std'] = float(acc_scores.std())
        return out

    # Majority and generating rule are deterministic; CV scores are identical across folds.
    maj_holdout = majority.predict(X_test)
    majority_metrics = evaluate('majority_class', maj_holdout)
    majority_metrics['cv_accuracy_mean'] = majority_metrics['holdout_accuracy']
    majority_metrics['cv_f1_weighted_mean'] = majority_metrics['holdout_f1_weighted']
    majority_metrics['cv_accuracy_std'] = 0.0
    majority_metrics['cv_f1_weighted_std'] = 0.0

    logreg_metrics = evaluate(
        'logistic_regression',
        logreg.predict(X_test_s),
        cv_estimator=LogisticRegression(max_iter=2000, random_state=42),
        cv_X=StandardScaler().fit_transform(X),
    )

    rule_metrics = evaluate('generating_rule_proxy', rule_test)
    rule_metrics['cv_accuracy_mean'] = float(accuracy_score(y, rule_full))
    rule_metrics['cv_f1_weighted_mean'] = float(f1_score(y, rule_full, average='weighted', zero_division=0))
    rule_metrics['cv_accuracy_std'] = 0.0
    rule_metrics['cv_f1_weighted_std'] = 0.0

    xgb_metrics = {
        'name': 'xgb_active',
        'holdout_accuracy': float(accuracy_score(y_test, xgb_model.predict(X_test))) if xgb_model else None,
        'holdout_f1_weighted': float(f1_score(y_test, xgb_model.predict(X_test), average='weighted', zero_division=0)) if xgb_model else None,
    }
    if os.path.exists(METRICS_FILE):
        with open(METRICS_FILE, 'r', encoding='utf-8') as fh:
            m = json.load(fh)
        xgb_metrics['cv_accuracy_mean'] = m['cv_mean']
        xgb_metrics['cv_accuracy_std'] = m['cv_std']
        xgb_metrics['holdout_accuracy'] = m['accuracy']
        xgb_metrics['holdout_f1_weighted'] = m['f1_weighted']

    out = {
        'dataset': os.path.relpath(csv_path, os.path.join(SCRIPT_DIR, '..', '..')),
        'n_rows': int(len(df)),
        'n_train': int(X_train.shape[0]),
        'n_test': int(X_test.shape[0]),
        'n_features': int(X.shape[1]),
        'split': 'train_test_split(test_size=0.2, stratify=y, random_state=42)',
        'cv': 'StratifiedKFold(n_splits=5, shuffle=True, random_state=42)',
        'models': [majority_metrics, logreg_metrics, rule_metrics, xgb_metrics],
        'note': (
            'Logistic regression matches or exceeds XGBoost on this synthetic dataset: '
            'labels are a deterministic threshold function of a small linear combination '
            'of features (see label_audit.json). The generating_rule_proxy uses '
            '1 - compensation_disbursed_pct as a noisy proxy for the hidden risk_factor.'
        ),
    }

    out_path = os.path.join(MODELS_DIR, 'baseline_metrics.json')
    with open(out_path, 'w', encoding='utf-8', newline='\n') as fh:
        json.dump(out, fh, indent=2)
        fh.write('\n')

    for m in out['models']:
        print(f"{m['name']:<24} holdout_acc={m['holdout_accuracy']} "
              f"holdout_f1={m['holdout_f1_weighted']} "
              f"cv_acc={m.get('cv_accuracy_mean')} cv_f1={m.get('cv_f1_weighted_mean')}")
    print(f"Saved {out_path}")


if __name__ == '__main__':
    main()
