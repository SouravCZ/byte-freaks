"""
FastAPI model server for Freebuff delay-risk predictions.
Serves predictions, simulations, and model info.

Run: uvicorn model_server:app --host 127.0.0.1 --port 8001
"""

import hmac
import os
import sys
import logging
from typing import Literal, Optional
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

# Ensure module imports work
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

from predict import RiskPredictor, get_predictor
from explain import explain_prediction, get_model_info

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = FastAPI(
    title="Freebuff ML Model Server",
    description="XGBoost multi-class delay-risk prediction API",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=os.getenv("CORS_ORIGINS", "http://localhost:5000").split(","),
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "X-ML-Secret"],
)


@app.middleware("http")
async def verify_shared_secret(request: Request, call_next):
    """Require X-ML-Secret header when ML_SHARED_SECRET is configured."""
    expected = os.getenv("ML_SHARED_SECRET", "")
    if expected:
        provided = request.headers.get("X-ML-Secret", "")
        if not hmac.compare_digest(provided, expected):
            return JSONResponse(status_code=401, content={"detail": "Invalid or missing X-ML-Secret"})
    return await call_next(request)


# --- Pydantic models ---

ProjectTypeEnum = Literal[
    "Border Infrastructure",
    "Highway",
    "Industrial",
    "Power Line",
    "Railway",
    "Resettlement",
]
StatusEnum = Literal["active", "completed", "on_hold", "planned"]
DisputeTypeEnum = Literal[
    "boundary",
    "compensation",
    "encroachment",
    "legal_challenge",
    "none",
    "title_dispute",
]


class ProjectFeatures(BaseModel):
    """Project features for prediction (all 28 engineered features derived from these 25 inputs)."""
    project_id: Optional[str] = None
    project_type: ProjectTypeEnum = "Highway"
    status: StatusEnum = "active"
    dispute_type: DisputeTypeEnum = "none"
    area_acquired_hectares: float = Field(default=5.0, gt=0.0, le=100000.0)
    dispute_duration_days: int = Field(default=0, ge=0, le=10000)
    pending_approvals_count: int = Field(default=0, ge=0, le=1000)
    avg_approval_turnaround_days: float = Field(default=20.0, ge=0.0, le=3650.0)
    stakeholder_responsiveness_score: float = Field(default=5.0, ge=0.0, le=100.0)
    compensation_assessed_inr: float = Field(default=500000.0, ge=0.0, le=1e12)
    compensation_disbursed_inr: float = Field(default=250000.0, ge=0.0, le=1e12)
    compensation_disbursed_pct: float = Field(default=0.5, ge=0.0, le=100.0)
    affected_families: int = Field(default=50, ge=0, le=1000000)
    displaced_families: int = Field(default=20, ge=0, le=1000000)
    rr_progress_percent: float = Field(default=50.0, ge=0.0, le=100.0)
    cohort_benchmark_days: int = Field(default=600, ge=1, le=10000)
    legal_dispute_flag: int = Field(default=0, ge=0, le=1)
    documentation_complete: int = Field(default=1, ge=0, le=1)
    rr_required: int = Field(default=0, ge=0, le=1)
    duration_proposed_to_scrutiny: float = Field(default=60.0, ge=0.0, le=10000.0)
    duration_scrutiny_to_notification: float = Field(default=60.0, ge=0.0, le=10000.0)
    duration_notification_to_declaration: float = Field(default=120.0, ge=0.0, le=10000.0)
    duration_declaration_to_award: float = Field(default=90.0, ge=0.0, le=10000.0)
    duration_award_to_compensation: float = Field(default=60.0, ge=0.0, le=10000.0)
    duration_compensation_to_possession: float = Field(default=60.0, ge=0.0, le=10000.0)
    duration_possession_to_closed: float = Field(default=45.0, ge=0.0, le=10000.0)


class SimulationRequest(BaseModel):
    """Request for counterfactual simulation."""
    project: ProjectFeatures
    modified_features: dict = Field(default_factory=dict)


class PredictionResponse(BaseModel):
    """Response from prediction."""
    risk_category: str
    risk_score: float
    probabilities: dict
    top_factors: list
    explanation: Optional[dict] = None


# --- Global predictor ---
_predictor: Optional[RiskPredictor] = None


def get_loaded_predictor() -> RiskPredictor:
    global _predictor
    if _predictor is None:
        _predictor = get_predictor()
    return _predictor


# --- Routes ---

@app.get("/health")
async def health():
    """Health check."""
    try:
        p = get_loaded_predictor()
        return {"status": "ok", "model_loaded": p._loaded}
    except Exception as e:
        return {"status": "error", "message": str(e)}


@app.post("/predict")
async def predict(project: ProjectFeatures):
    """Predict risk category for a project."""
    try:
        predictor = get_loaded_predictor()
        project_dict = project.model_dump()
        result = predictor.predict(project_dict)

        # Add explanation
        explanation = explain_prediction(project_dict, result)
        result['explanation'] = explanation

        return result
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except FileNotFoundError as e:
        raise HTTPException(status_code=503, detail=f"Model not trained: {e}")
    except Exception as e:
        logger.error(f"Prediction error: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/simulate")
async def simulate(request: SimulationRequest):
    """Counterfactual simulation - predict with modified features."""
    try:
        predictor = get_loaded_predictor()
        original_dict = request.project.model_dump()

        # Original prediction
        original = predictor.predict(original_dict)

        # Modified prediction
        modified_dict = {**original_dict, **request.modified_features}
        simulated = predictor.predict(modified_dict)

        delta = simulated['risk_score'] - original['risk_score']

        return {
            'original_score': original['risk_score'],
            'original_category': original['risk_category'],
            'simulated_score': simulated['risk_score'],
            'simulated_category': simulated['risk_category'],
            'delta': delta,
            'original_probabilities': original['probabilities'],
            'simulated_probabilities': simulated['probabilities'],
            'top_factors': simulated['top_factors'],
        }
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except FileNotFoundError as e:
        raise HTTPException(status_code=503, detail=f"Model not trained: {e}")
    except Exception as e:
        logger.error(f"Simulation error: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/model/info")
async def model_info():
    """Get model metadata and metrics."""
    try:
        info = get_model_info()
        return info
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/model/features")
async def model_features():
    """Get the list of features used by the model."""
    try:
        predictor = get_loaded_predictor()
        return {
            'feature_cols': predictor.feature_meta['feature_cols'],
            'target_classes': predictor.feature_meta['target_classes'],
            'n_features': len(predictor.feature_meta['feature_cols']),
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/batch-predict")
async def batch_predict(projects: list[ProjectFeatures]):
    """Batch predict for multiple projects."""
    try:
        predictor = get_loaded_predictor()
        results = []
        for project in projects:
            project_dict = project.model_dump()
            result = predictor.predict(project_dict)
            result['project_id'] = project.project_id
            results.append(result)
        return {'predictions': results, 'count': len(results)}
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


if __name__ == '__main__':
    import uvicorn
    host = os.getenv("ML_HOST", "127.0.0.1")
    port = int(os.getenv("ML_PORT", "8001"))
    uvicorn.run(app, host=host, port=port)
