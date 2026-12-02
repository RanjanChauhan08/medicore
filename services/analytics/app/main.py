"""MediCore clinical analytics service.

Stateless: the API sends de-identified rows and gets statistics back. PostgreSQL, owned by the API,
stays the single source of truth. This service reports on operations (utilisation, waiting, lab
turnaround, population profile); it never produces diagnoses or treatment recommendations.
"""

import time
import uuid
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from prometheus_client import CONTENT_TYPE_LATEST, Counter, Histogram, generate_latest

from . import reports
from .auth import require_service_token
from .config import get_settings
from .errors import ApiError
from .logging import configure, request_id_var
from .processing.pipeline import process_appointments, process_labs
from .schemas import DatasetRequest, PopulationRequest, TurnaroundRequest, UtilizationRequest, WaitTimeRequest

REQUESTS = Histogram("analytics_request_seconds", "Request duration", ["path", "status"])
COMPUTATIONS = Counter("analytics_reports_total", "Reports computed by endpoint", ["endpoint"])
logger = configure("INFO")
state = {"ready": False}


@asynccontextmanager
async def lifespan(_: FastAPI):
    settings = get_settings()  # fail fast on bad configuration
    logger.setLevel(settings.log_level)
    state["ready"] = True
    logger.info("analytics service started")
    yield
    state["ready"] = False
    logger.info("analytics service stopping")


app = FastAPI(title="MediCore Clinical Analytics", version="1.0.0", lifespan=lifespan)


@app.middleware("http")
async def request_context(request: Request, call_next):
    incoming = request.headers.get("x-request-id", "")
    rid = incoming if 8 <= len(incoming) <= 64 and incoming.replace("-", "").replace("_", "").isalnum() else str(uuid.uuid4())
    token = request_id_var.set(rid)
    started = time.perf_counter()
    try:
        response = await call_next(request)
    finally:
        request_id_var.reset(token)
    elapsed = time.perf_counter() - started
    response.headers["X-Request-Id"] = rid
    if request.url.path not in ("/health", "/metrics"):
        REQUESTS.labels(request.url.path, str(response.status_code)).observe(elapsed)
        request_id_var.set(rid)
        logger.info("request", extra={"path": request.url.path, "status": response.status_code, "durationMs": round(elapsed * 1000, 1)})
    return response


def _error(status: int, code: str, message: str, fields: dict | None = None) -> JSONResponse:
    body: dict = {"error": {"code": code, "message": message, "requestId": request_id_var.get()}}
    if fields:
        body["error"]["fields"] = fields
    return JSONResponse(status_code=status, content=body)


@app.exception_handler(ApiError)
async def api_error(_: Request, exc: ApiError):
    return _error(exc.status, exc.code, exc.message)


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, exc: RequestValidationError):
    fields: dict[str, list[str]] = {}
    for err in exc.errors()[:20]:
        key = ".".join(str(p) for p in err["loc"][1:]) or "body"
        fields.setdefault(key, []).append(err["msg"])
    return _error(422, "VALIDATION_ERROR", "The payload is not valid.", fields)


@app.exception_handler(Exception)
async def unexpected(_: Request, exc: Exception):
    logger.error(f"unhandled error: {type(exc).__name__}")
    return _error(500, "INTERNAL_ERROR", "Something went wrong.")


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/ready")
def ready():
    if not state["ready"]:
        return JSONResponse(status_code=503, content={"status": "not_ready"})
    return {"status": "ready"}


@app.get("/metrics")
def metrics():
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)


Caller = Annotated[str, Depends(require_service_token)]


DISCLAIMER = "Operational statistics on synthetic data. Not for diagnosis or treatment decisions."


def _wrap(result: dict) -> dict:
    return {"data": {**result, "disclaimer": DISCLAIMER}}


@app.post("/v1/reports/utilization")
def utilization(body: UtilizationRequest, _: Caller):
    COMPUTATIONS.labels("utilization").inc()
    return _wrap(reports.utilization([a.model_dump() for a in body.appointments], [c.model_dump() for c in body.capacity]))


@app.post("/v1/reports/wait-times")
def wait_times(body: WaitTimeRequest, _: Caller):
    COMPUTATIONS.labels("wait_times").inc()
    return _wrap(reports.wait_times([v.model_dump() for v in body.visits]))


@app.post("/v1/reports/lab-turnaround")
def lab_turnaround(body: TurnaroundRequest, _: Caller):
    COMPUTATIONS.labels("lab_turnaround").inc()
    return _wrap(reports.lab_turnaround([o.model_dump() for o in body.orders], body.asOf))


@app.post("/v1/reports/population")
def population(body: PopulationRequest, _: Caller):
    COMPUTATIONS.labels("population").inc()
    return _wrap(reports.population([p.model_dump() for p in body.patients], body.minCellSize))


@app.post("/v1/datasets/labs/process")
def labs_dataset(body: DatasetRequest, _: Caller):
    COMPUTATIONS.labels("dataset_labs").inc()
    result = process_labs(body.rows)
    logger.info("lab dataset processed", extra={"input": result["input"], "quarantined": result["quarantined"]})
    return _wrap(result)


@app.post("/v1/datasets/appointments/process")
def appointments_dataset(body: DatasetRequest, _: Caller):
    COMPUTATIONS.labels("dataset_appointments").inc()
    result = process_appointments(body.rows)
    logger.info("appointment dataset processed", extra={"input": result["input"], "quarantined": result["quarantined"]})
    return _wrap(result)
