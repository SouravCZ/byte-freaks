"""Produce script-backed metrics used by docs/MODEL_CARD.md.

Writes models/card_metrics.json with per-class precision/recall/f1/support,
confusion matrix, and mean |SHAP| top features on the same held-out split as train.py.
"""

import json
import os
import sys

import joblib
import numpy as np
import pandas as pd
import shap
from sklearn.metrics import classification_report, confusion_matrix
from sklearn.model_selection import train_test_split
from sklearn.preprocessing import LabelEncoder

from train import TARGET_CLASSES, engineer_features, get_feature_columns

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
MODELS_DIR = os.path.join(SCRIPT_DIR, '..', '..', 'models')
DEFAULT_CSV = os.path.join(SCRIPT_DIR, '..', 'data', 'output', 'projects.csv')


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

    model = joblib.load(os.path.join(MODELS_DIR, 'xgb_risk_synthetic_v2.joblib'))
    explainer = joblib.load(os.path.join(MODELS_DIR, 'shap_explainer.joblib'))
    y_pred = model.predict(X_test)

    report = classification_report(
        y_test, y_pred, target_names=TARGET_CLASSES, output_dict=True, zero_division=0
    )
    cm = confusion_matrix(y_test, y_pred)

    shap_values = explainer.shap_values(X_test[:200])
    if isinstance(shap_values, list):
        mean_abs = np.mean([np.abs(v).mean(axis=0) for v in shap_values], axis=0)
    else:
        arr = np.asarray(shap_values)
        mean_abs = (
            np.abs(arr).mean(axis=(0, 2)) if arr.ndim == 3 else np.abs(arr).mean(axis=0)
        )
    top = sorted(zip(feature_cols, mean_abs), key=lambda kv: kv[1], reverse=True)[:10]

    out = {
        'per_class': {
            cls: {
                'precision': float(report[cls]['precision']),
                'recall': float(report[cls]['recall']),
                'f1_score': float(report[cls]['f1-score']),
                'support': int(report[cls]['support']),
            }
            for cls in TARGET_CLASSES
        },
        'confusion_matrix': cm.tolist(),
        'shap_top_features': [
            {'feature': feat, 'mean_abs_shap': float(val)} for feat, val in top
        ],
        'shap_sample_size': int(min(200, len(X_test))),
    }
    out_path = os.path.join(MODELS_DIR, 'card_metrics.json')
    with open(out_path, 'w', encoding='utf-8', newline='\n') as fh:
        json.dump(out, fh, indent=2)
        fh.write('\n')
    print(f"Saved {out_path}")
    for cls, v in out['per_class'].items():
        print(f"  {cls:<9} precision={v['precision']:.4f} recall={v['recall']:.4f} f1={v['f1_score']:.4f} support={v['support']}")
    print("SHAP top 10:", [f['feature'] for f in out['shap_top_features']])


if __name__ == '__main__':
    main()
