"""ML pipeline tests: feature engineering, /predict schema, artifact loading, metrics consistency."""

import json
import os
import subprocess
import sys

import joblib
import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
MODELS_DIR = os.path.join(ROOT, 'models')
sys.path.insert(0, os.path.join(ROOT, 'ml', 'src'))

from model_server import app  # noqa: E402
from predict import RiskPredictor  # noqa: E402
from train import LEAKAGE_COLS, TARGET_CLASSES, engineer_features, get_feature_columns  # noqa: E402


@pytest.fixture(scope='module')
def dataset():
    path = os.path.join(ROOT, 'ml', 'data', 'output', 'projects.csv')
    return pd.read_csv(path)


def test_feature_engineering(dataset):
    engineered, encoders = engineer_features(dataset)
    cols = get_feature_columns()
    assert len(cols) == 28
    assert len(set(cols)) == len(cols)
    assert not set(cols) & set(LEAKAGE_COLS)
    for derived in ['total_stage_duration', 'compensation_gap_pct', 'displaced_ratio']:
        assert derived in engineered.columns
        assert derived in cols
    for cat in encoders:
        assert f'{cat}_enc' in cols
    assert np.isfinite(engineered[cols].fillna(0).values).all()


def test_model_and_encoder_loading():
    predictor = RiskPredictor()
    predictor.load()
    assert predictor._loaded
    assert len(predictor.feature_meta['feature_cols']) == 28
    assert predictor.feature_meta['target_classes'] == TARGET_CLASSES
    assert isinstance(predictor.model, object)
    assert isinstance(predictor.encoders, dict)
    assert set(predictor.encoders) == {'project_type', 'status', 'dispute_type'}
    assert os.path.exists(os.path.join(MODELS_DIR, 'shap_explainer.joblib'))
    assert joblib.load(os.path.join(MODELS_DIR, 'shap_explainer.joblib')) is not None


def test_predict_endpoint_schema():
    client = TestClient(app)
    valid = {
        'project_id': 'TEST-001',
        'project_type': 'Highway',
        'state': 'West Bengal',
        'rr_progress_percent': 80.0,
        'dispute_duration_days': 10,
        'compensation_disbursed_pct': 0.8,
    }
    res = client.post('/predict', json=valid)
    assert res.status_code == 200
    body = res.json()
    assert body['risk_category'] in TARGET_CLASSES
    assert 0.0 <= body['risk_score'] <= 1.0
    assert set(body['probabilities']) == set(TARGET_CLASSES)
    assert abs(sum(body['probabilities'].values()) - 1.0) < 1e-5
    assert isinstance(body['top_factors'], list)
    assert body['explanation']['risk_category'] == body['risk_category']

    invalid = client.post('/predict', json={'area_acquired_hectares': 'not-a-number'})
    assert invalid.status_code == 422

    unseen_cat = client.post('/predict', json={'project_type': 'UnseenCategoryXYZ'})
    assert unseen_cat.status_code == 422
    assert 'project_type' in str(unseen_cat.json()['detail'])

    predictor = RiskPredictor()
    predictor.load()
    with pytest.raises(ValueError, match='Allowed values'):
        predictor.encode_project({'project_type': 'UnseenCategoryXYZ'})


def test_metrics_file_consistency(dataset):
    with open(os.path.join(MODELS_DIR, 'model_metrics.json'), encoding='utf-8') as fh:
        metrics = json.load(fh)

    from sklearn.metrics import accuracy_score, f1_score
    from sklearn.model_selection import train_test_split
    from sklearn.preprocessing import LabelEncoder

    df, _ = engineer_features(dataset)
    X = df[get_feature_columns()].fillna(0).values
    le = LabelEncoder()
    le.classes_ = np.array(TARGET_CLASSES)
    y = le.transform(df['risk_category'])
    train_idx, test_idx = train_test_split(
        np.arange(len(y)), test_size=0.2, stratify=y, random_state=42
    )
    y_test = y[test_idx]

    predictor = RiskPredictor()
    predictor.load()
    preds = predictor.model.predict(X[test_idx])
    assert metrics['n_train'] == len(train_idx)
    assert metrics['n_test'] == len(test_idx)
    assert metrics['n_features'] == X.shape[1]
    assert abs(metrics['accuracy'] - accuracy_score(y_test, preds)) < 1e-6
    assert abs(metrics['f1_weighted'] - f1_score(y_test, preds, average='weighted', zero_division=0)) < 1e-6

    result = subprocess.run(
        [sys.executable, os.path.join(ROOT, 'scripts', 'verify_artifacts.py')],
        capture_output=True,
        text=True,
        check=True,
    )
    assert 'ARTIFACT_VERIFICATION_OK' in result.stdout


def test_shared_secret_enforcement(monkeypatch):
    client = TestClient(app)
    monkeypatch.setenv('ML_SHARED_SECRET', 'super-secret-value')
    no_header = client.post('/predict', json={'project_type': 'Highway'})
    assert no_header.status_code == 401

    wrong_header = client.post('/predict', json={'project_type': 'Highway'}, headers={'X-ML-Secret': 'wrong'})
    assert wrong_header.status_code == 401

    ok = client.post('/predict', json={'project_type': 'Highway'}, headers={'X-ML-Secret': 'super-secret-value'})
    assert ok.status_code == 200


def test_feature_range_and_enum_validation():
    client = TestClient(app)
    bad_cases = [
        {'area_acquired_hectares': -1.0},
        {'rr_progress_percent': 150.0},
        {'compensation_disbursed_pct': -0.1},
        {'legal_dispute_flag': 2},
        {'cohort_benchmark_days': 0},
        {'duration_proposed_to_scrutiny': -5},
        {'status': 'invalid_status'},
        {'dispute_type': 'invalid_dispute'},
    ]
    for payload in bad_cases:
        res = client.post('/predict', json=payload)
        assert res.status_code == 422, f'Expected 422 for {payload}, got {res.status_code}'
