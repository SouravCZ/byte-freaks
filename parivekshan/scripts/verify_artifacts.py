import json
from pathlib import Path
import joblib

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / 'models'

def main():
    model_path = MODELS / 'xgb_risk_synthetic_v2.joblib'
    meta_path = MODELS / 'feature_meta.json'
    metrics_path = MODELS / 'model_metrics.json'
    enc_path = MODELS / 'label_encoders.joblib'
    shap_path = MODELS / 'shap_explainer.joblib'
    for p in [model_path, meta_path, metrics_path, enc_path, shap_path]:
        if not p.exists():
            raise SystemExit(f'MISSING: {p}')

    model = joblib.load(model_path)
    meta = json.loads(meta_path.read_text())
    metrics = json.loads(metrics_path.read_text())
    enc = joblib.load(enc_path)
    joblib.load(shap_path)

    feature_cols = meta.get('feature_cols', [])
    target_classes = meta.get('target_classes', [])
    n_features_model = getattr(model, 'n_features_in_', None)

    problems = []
    if n_features_model != len(feature_cols):
        problems.append(f'model n_features_in_={n_features_model} != feature_meta={len(feature_cols)}')
    if metrics.get('n_features') != len(feature_cols):
        problems.append(f'metrics.n_features={metrics.get("n_features")} != feature_meta={len(feature_cols)}')
    if set(enc.keys()) != set(meta.get('encoder_classes', {}).keys()):
        problems.append(f'encoder keys {sorted(enc.keys())} != meta.encoder_classes {sorted(meta.get("encoder_classes", {}).keys())}')
    if metrics.get('model_version') not in (None, 'synthetic_v2'):
        # allow during migration but flag
        problems.append(f'unexpected model_version={metrics.get("model_version")}')
    if not target_classes:
        problems.append('target_classes missing')

    # basic metric sanity
    for k in ['accuracy','precision_weighted','recall_weighted','f1_weighted','n_train','n_test']:
        if k not in metrics:
            problems.append(f'missing metric {k}')

    if problems:
        print('ARTIFACT_VERIFICATION_FAILED')
        for p in problems:
            print('-', p)
        raise SystemExit(1)

    print('ARTIFACT_VERIFICATION_OK')
    print(f'model={model_path.name}')
    print(f'n_features={len(feature_cols)}')
    print(f'target_classes={target_classes}')
    print(f'accuracy={metrics.get("accuracy")}')
    print(f'f1_weighted={metrics.get("f1_weighted")}')
    print(f'n_train={metrics.get("n_train")} n_test={metrics.get("n_test")}')

if __name__ == '__main__':
    main()
