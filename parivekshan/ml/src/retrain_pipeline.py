"""Gated retrain pipeline for the XGBoost delay-risk classifier.

Trains a candidate into models/candidate/ using the exact 29-feature pipeline from
train.py, evaluates both candidate and active model on the same fixed holdout, and
promotes only when configurable thresholds are met. Every attempt is logged to
models/retrain_log.jsonl.

Environment variables:
    RETRAIN_MIN_ACCURACY     absolute minimum candidate accuracy (default 0.0)
    RETRAIN_MIN_IMPROVEMENT  required accuracy gain over active (default 0.01)
    RETRAIN_MAX_REGRESSION   max allowed weighted-F1 regression (default 0.01)
    RETRAIN_DATA_CSV         optional dataset path; defaults to canonical synthetic CSV

Usage:
    python retrain_pipeline.py [--csv PATH]
"""

import argparse
import json
import os
import shutil
import sys
from datetime import datetime

import joblib
import numpy as np
import pandas as pd
import xgboost as xgb
from sklearn.metrics import accuracy_score, f1_score
from sklearn.model_selection import train_test_split
from sklearn.preprocessing import LabelEncoder
from sklearn.utils.class_weight import compute_sample_weight

from train import (
    CAT_COLS,
    TARGET_CLASSES,
    engineer_features,
    get_feature_columns,
)

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
MODELS_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, '..', '..', 'models'))
CANDIDATE_DIR = os.path.join(MODELS_DIR, 'candidate')
ARCHIVE_DIR = os.path.join(MODELS_DIR, 'archive')
ACTIVE_MODEL = os.path.join(MODELS_DIR, 'xgb_risk_synthetic_v2.joblib')
ACTIVE_ENCODERS = os.path.join(MODELS_DIR, 'label_encoders.joblib')
ACTIVE_META = os.path.join(MODELS_DIR, 'feature_meta.json')
ACTIVE_METRICS = os.path.join(MODELS_DIR, 'model_metrics.json')
LOG_PATH = os.path.join(MODELS_DIR, 'retrain_log.jsonl')
DEFAULT_CSV = os.path.abspath(os.path.join(SCRIPT_DIR, '..', 'data', 'output', 'projects.csv'))

MIN_ACCURACY = float(os.getenv('RETRAIN_MIN_ACCURACY', '0.0'))
MIN_IMPROVEMENT = float(os.getenv('RETRAIN_MIN_IMPROVEMENT', '0.01'))
MAX_REGRESSION = float(os.getenv('RETRAIN_MAX_REGRESSION', '0.01'))


def load_data(csv_path):
    df = pd.read_csv(csv_path)
    df, encoders = engineer_features(df)
    return df, encoders


def evaluate_on_holdout(model, X_test, y_test):
    preds = model.predict(X_test)
    return {
        'accuracy': float(accuracy_score(y_test, preds)),
        'f1_weighted': float(f1_score(y_test, preds, average='weighted', zero_division=0)),
    }


def train_candidate(X_train, y_train):
    sample_weights = compute_sample_weight('balanced', y_train)
    model = xgb.XGBClassifier(
        n_estimators=300,
        max_depth=8,
        learning_rate=0.05,
        subsample=0.8,
        colsample_bytree=0.8,
        min_child_weight=5,
        gamma=0.1,
        reg_alpha=0.1,
        reg_lambda=1.0,
        objective='multi:softprob',
        num_class=len(TARGET_CLASSES),
        eval_metric='mlogloss',
        random_state=42,
    )
    model.fit(X_train, y_train, sample_weight=sample_weights)
    return model


def append_log(entry):
    os.makedirs(MODELS_DIR, exist_ok=True)
    with open(LOG_PATH, 'a', encoding='utf-8', newline='\n') as fh:
        fh.write(json.dumps(entry, default=str) + '\n')


def promote(candidate_result, timestamp, encoders, feature_cols):
    os.makedirs(ARCHIVE_DIR, exist_ok=True)
    for src, name in [
        (ACTIVE_MODEL, 'xgb_risk_synthetic_v2.joblib'),
        (ACTIVE_ENCODERS, 'label_encoders.joblib'),
        (ACTIVE_META, 'feature_meta.json'),
        (ACTIVE_METRICS, 'model_metrics.json'),
    ]:
        if os.path.exists(src):
            shutil.copy2(src, os.path.join(ARCHIVE_DIR, f'{timestamp}_{name}'))

    shutil.copy2(candidate_result['model_path'], ACTIVE_MODEL)
    shutil.copy2(candidate_result['encoders_path'], ACTIVE_ENCODERS)
    shutil.copy2(candidate_result['meta_path'], ACTIVE_META)
    shutil.copy2(candidate_result['metrics_path'], ACTIVE_METRICS)


def run_pipeline(csv_path=None):
    csv_path = csv_path or os.getenv('RETRAIN_DATA_CSV') or DEFAULT_CSV
    timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
    entry = {
        'timestamp': datetime.now().isoformat(),
        'dataset': os.path.relpath(csv_path, os.path.abspath(os.path.join(SCRIPT_DIR, '..', '..'))),
        'thresholds': {
            'min_accuracy': MIN_ACCURACY,
            'min_improvement': MIN_IMPROVEMENT,
            'max_regression': MAX_REGRESSION,
        },
        'status': 'error',
    }
    try:
        os.makedirs(CANDIDATE_DIR, exist_ok=True)
        df, encoders = load_data(csv_path)
        feature_cols = get_feature_columns()
        target_le = LabelEncoder()
        target_le.classes_ = np.array(TARGET_CLASSES)
        y = target_le.transform(df['risk_category'])
        X = df[feature_cols].fillna(0).values

        X_train, X_test, y_train, y_test = train_test_split(
            X, y, test_size=0.2, stratify=y, random_state=42
        )

        candidate = train_candidate(X_train, y_train)
        candidate_metrics = evaluate_on_holdout(candidate, X_test, y_test)

        active_metrics = None
        if os.path.exists(ACTIVE_MODEL):
            active = joblib.load(ACTIVE_MODEL)
            active_metrics = evaluate_on_holdout(active, X_test, y_test)
        else:
            with open(ACTIVE_METRICS, 'r', encoding='utf-8') as fh:
                m = json.load(fh)
            active_metrics = {'accuracy': m['accuracy'], 'f1_weighted': m['f1_weighted']}

        entry['active'] = active_metrics
        entry['candidate'] = candidate_metrics

        acc_gain = candidate_metrics['accuracy'] - active_metrics['accuracy']
        f1_regression = active_metrics['f1_weighted'] - candidate_metrics['f1_weighted']
        meets_gate = (
            candidate_metrics['accuracy'] >= MIN_ACCURACY
            and acc_gain >= MIN_IMPROVEMENT
            and f1_regression <= MAX_REGRESSION
        )
        entry['accuracy_gain'] = float(acc_gain)
        entry['f1_regression'] = float(f1_regression)
        entry['meets_gate'] = bool(meets_gate)

        candidate_result = {
            'model_path': os.path.join(CANDIDATE_DIR, f'xgb_candidate_{timestamp}.joblib'),
            'encoders_path': os.path.join(CANDIDATE_DIR, f'label_encoders_{timestamp}.joblib'),
            'meta_path': os.path.join(CANDIDATE_DIR, f'feature_meta_{timestamp}.json'),
            'metrics_path': os.path.join(CANDIDATE_DIR, f'metrics_{timestamp}.json'),
        }
        joblib.dump(candidate, candidate_result['model_path'])
        joblib.dump(encoders, candidate_result['encoders_path'])
        with open(candidate_result['meta_path'], 'w', encoding='utf-8') as fh:
            json.dump(
                {
                    'feature_cols': feature_cols,
                    'target_classes': TARGET_CLASSES,
                    'encoder_classes': {
                        col: encoders[col].classes_.tolist() for col in CAT_COLS
                    },
                },
                fh,
                indent=2,
            )
        with open(candidate_result['metrics_path'], 'w', encoding='utf-8') as fh:
            json.dump(
                {
                    'model_version': f'candidate_{timestamp}',
                    **candidate_metrics,
                    'n_train': int(X_train.shape[0]),
                    'n_test': int(X_test.shape[0]),
                    'n_features': int(X.shape[1]),
                    'training_date': datetime.now().isoformat(),
                },
                fh,
                indent=2,
            )

        if meets_gate:
            promote(candidate_result, timestamp, encoders, feature_cols)
            entry['status'] = 'promoted'
            print(f"Promoted candidate: accuracy {candidate_metrics['accuracy']:.4f} "
                  f"(gain {acc_gain:+.4f}), F1 {candidate_metrics['f1_weighted']:.4f}")
        else:
            entry['status'] = 'rejected'
            print(f"Rejected candidate: accuracy {candidate_metrics['accuracy']:.4f} "
                  f"(gain {acc_gain:+.4f}), F1 {candidate_metrics['f1_weighted']:.4f} "
                  f"(regression {f1_regression:+.4f})")
    except Exception as exc:
        entry['error'] = str(exc)
        print(f"Retrain failed: {exc}")
    finally:
        append_log(entry)
    return entry


def main():
    parser = argparse.ArgumentParser(description='Gated XGBoost retrain pipeline')
    parser.add_argument('--csv', default=None, help='Dataset CSV path')
    args = parser.parse_args()
    result = run_pipeline(args.csv)
    print(json.dumps(result, indent=2, default=str))


if __name__ == '__main__':
    main()
