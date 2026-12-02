"""
Local FHIR R4 mock server (Assessment 08). A small, honest stand-in for a real FHIR server so the
exchange can be developed and tested offline with synthetic data:

* create, read, update, conditional update (PUT ?identifier=system|value) and search for
  Patient, Appointment, Encounter and Observation;
* server-assigned ids, meta.versionId / lastUpdated, ETag headers, searchset Bundles;
* structural validation with OperationOutcome errors;
* fault injection (POST /_mock/faults) to rehearse outages, slow responses and rate limiting.

It is NOT a conformant FHIR server (no profiles, terminology or full search grammar) - see README.
"""

import asyncio
import json
import os
import random
import threading
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

TYPES = {"Patient", "Appointment", "Encounter", "Observation"}
REQUIRED = {
    "Patient": ["name"],
    "Appointment": ["status", "participant"],
    "Encounter": ["status", "class", "subject"],
    "Observation": ["status", "code", "subject"],
}
STATUS = {
    "Appointment": {
        "proposed",
        "pending",
        "booked",
        "arrived",
        "fulfilled",
        "cancelled",
        "noshow",
        "entered-in-error",
        "checked-in",
        "waitlist",
    },
    "Encounter": {"planned", "arrived", "triaged", "in-progress", "onleave", "finished", "cancelled", "entered-in-error", "unknown"},
    "Observation": {"registered", "preliminary", "final", "amended", "corrected", "cancelled", "entered-in-error", "unknown"},
}
FHIR_JSON = "application/fhir+json"

app = FastAPI(title="MediCore FHIR mock (synthetic data only)", version="1.0.0")
_lock = threading.Lock()
store: dict[str, dict[str, dict]] = {t: {} for t in TYPES}
faults = {"failureRate": 0.0, "delayMs": 0, "status": 503}
STORE_FILE = os.environ.get("FHIR_MOCK_STORE")


def _now() -> str:
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


def _persist() -> None:
    if STORE_FILE:
        Path(STORE_FILE).write_text(json.dumps(store))


def _load() -> None:
    if STORE_FILE and Path(STORE_FILE).is_file():
        store.update(json.loads(Path(STORE_FILE).read_text()))


def _seed() -> None:
    """Two synthetic patients that can be imported into MediCore, plus one that fails validation."""
    for rid, given, family, dob, gender in [
        ("syn-pat-1", "Nila", "Varghese", "1990-06-15", "female"),
        ("syn-pat-2", "Omar", "Qureshi", "1968-02-03", "male"),
    ]:
        store["Patient"].setdefault(
            rid,
            {
                "resourceType": "Patient",
                "id": rid,
                "meta": {"versionId": "1", "lastUpdated": _now(), "security": [{"code": "HTEST"}]},
                "identifier": [{"system": "urn:example:sandbox", "value": rid}],
                "name": [{"use": "official", "family": family, "given": [given]}],
                "gender": gender,
                "birthDate": dob,
                "telecom": [{"system": "phone", "value": "+919800055501"}],
                "address": [{"city": "Kochi"}],
            },
        )
    store["Patient"].setdefault(
        "syn-bad-1", {"resourceType": "Patient", "id": "syn-bad-1", "meta": {"versionId": "1"}, "name": [{"family": "NoBirthDate"}]}
    )


_load()
_seed()


def outcome(status: int, code: str, diagnostics: str) -> JSONResponse:
    return JSONResponse(
        status_code=status,
        media_type=FHIR_JSON,
        content={"resourceType": "OperationOutcome", "issue": [{"severity": "error", "code": code, "diagnostics": diagnostics}]},
    )


def resource_response(res: dict, status: int = 200) -> JSONResponse:
    return JSONResponse(status_code=status, media_type=FHIR_JSON, content=res, headers={"ETag": f'W/"{res["meta"]["versionId"]}"'})


@app.middleware("http")
async def inject_faults(request: Request, call_next):
    if request.url.path.startswith("/fhir/") and not request.url.path.endswith("/metadata"):
        if faults["delayMs"]:
            await asyncio.sleep(faults["delayMs"] / 1000)
        forced = request.headers.get("x-mock-fail")
        if forced and forced.isdigit():
            return outcome(int(forced), "transient", "Fault injected by request header")
        if faults["failureRate"] and random.random() < faults["failureRate"]:
            return outcome(int(faults["status"]), "transient", "Fault injected (simulated outage)")
    return await call_next(request)


def validate(rtype: str, body: Any) -> str | None:
    if not isinstance(body, dict):
        return "Body must be a JSON object"
    if body.get("resourceType") != rtype:
        return f"resourceType must be {rtype}"
    missing = [f for f in REQUIRED[rtype] if not body.get(f)]
    if missing:
        return f"Missing required element(s): {', '.join(missing)}"
    if rtype in STATUS and body.get("status") not in STATUS[rtype]:
        return f"Invalid status {body.get('status')!r}"
    if rtype == "Patient" and "birthDate" in body and not (isinstance(body["birthDate"], str) and len(body["birthDate"]) in (4, 7, 10)):
        return "birthDate must be a FHIR date"
    return None


def matches_identifier(res: dict, token: str) -> bool:
    system, _, value = token.partition("|") if "|" in token else ("", "", token)
    return any((not system or i.get("system") == system) and i.get("value") == value for i in res.get("identifier", []))


def _save(rtype: str, rid: str, body: dict) -> tuple[dict, bool]:
    with _lock:
        existing = store[rtype].get(rid)
        version = int(existing["meta"]["versionId"]) + 1 if existing else 1
        res = {**body, "id": rid, "meta": {**body.get("meta", {}), "versionId": str(version), "lastUpdated": _now()}}
        store[rtype][rid] = res
        _persist()
        return res, existing is None


@app.get("/fhir/metadata")
def metadata():
    return JSONResponse(
        media_type=FHIR_JSON,
        content={
            "resourceType": "CapabilityStatement",
            "status": "active",
            "kind": "instance",
            "fhirVersion": "4.0.1",
            "format": ["json"],
            "software": {"name": "MediCore FHIR mock", "version": "1.0.0"},
            "rest": [
                {
                    "mode": "server",
                    "resource": [
                        {
                            "type": t,
                            "interaction": [{"code": c} for c in ("read", "create", "update", "search-type")],
                            "conditionalUpdate": True,
                        }
                        for t in sorted(TYPES)
                    ],
                }
            ],
        },
    )


async def _body(request: Request) -> Any:
    try:
        return await request.json()
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None


@app.post("/fhir/{rtype}")
async def create(rtype: str, request: Request):
    if rtype not in TYPES:
        return outcome(404, "not-supported", f"Resource type {rtype} is not supported")
    body = await _body(request)
    if problem := validate(rtype, body):
        return outcome(422, "invariant", problem)
    if cond := request.headers.get("if-none-exist"):  # conditional create: identifier=system|value
        token = cond.removeprefix("identifier=")
        found = [r for r in store[rtype].values() if matches_identifier(r, token)]
        if len(found) > 1:
            return outcome(412, "duplicate", "Multiple matches for If-None-Exist")
        if found:
            return resource_response(found[0], 200)
    res, _ = _save(rtype, str(uuid.uuid4()), body)
    return resource_response(res, 201)


@app.put("/fhir/{rtype}")
async def conditional_update(rtype: str, request: Request, identifier: str | None = None):
    """PUT /fhir/Patient?identifier=system|value: update the match, or create when there is none (idempotent)."""
    if rtype not in TYPES:
        return outcome(404, "not-supported", f"Resource type {rtype} is not supported")
    if not identifier:
        return outcome(400, "required", "Conditional update needs ?identifier=system|value")
    body = await _body(request)
    if problem := validate(rtype, body):
        return outcome(422, "invariant", problem)
    found = [r for r in store[rtype].values() if matches_identifier(r, identifier)]
    if len(found) > 1:
        return outcome(412, "multiple-matches", "More than one resource matches the identifier")
    res, created = _save(rtype, found[0]["id"] if found else str(uuid.uuid4()), body)
    return resource_response(res, 201 if created else 200)


@app.put("/fhir/{rtype}/{rid}")
async def update(rtype: str, rid: str, request: Request):
    if rtype not in TYPES:
        return outcome(404, "not-supported", f"Resource type {rtype} is not supported")
    body = await _body(request)
    if problem := validate(rtype, body):
        return outcome(422, "invariant", problem)
    if body.get("id") and body["id"] != rid:
        return outcome(400, "invalid", "Body id does not match the URL")
    res, created = _save(rtype, rid, body)
    return resource_response(res, 201 if created else 200)


@app.get("/fhir/{rtype}/{rid}")
def read(rtype: str, rid: str):
    if rtype not in TYPES:
        return outcome(404, "not-supported", f"Resource type {rtype} is not supported")
    res = store[rtype].get(rid)
    if not res:
        return outcome(404, "not-found", f"{rtype}/{rid} is not known")
    return resource_response(res)


@app.get("/fhir/{rtype}")
def search(rtype: str, identifier: str | None = None, subject: str | None = None, patient: str | None = None, _count: int = 50):
    if rtype not in TYPES:
        return outcome(404, "not-supported", f"Resource type {rtype} is not supported")
    results = list(store[rtype].values())
    if identifier:
        results = [r for r in results if matches_identifier(r, identifier)]
    ref = subject or patient
    if ref:
        want = ref if "/" in ref else f"Patient/{ref}"
        results = [
            r
            for r in results
            if r.get("subject", {}).get("reference") == want
            or any(p.get("actor", {}).get("reference") == want for p in r.get("participant", []))
        ]
    page = results[: max(1, min(_count, 200))]
    return JSONResponse(
        media_type=FHIR_JSON,
        content={"resourceType": "Bundle", "type": "searchset", "total": len(results), "entry": [{"resource": r} for r in page]},
    )


@app.post("/_mock/faults")
async def set_faults(request: Request):
    body = await _body(request) or {}
    faults["failureRate"] = float(max(0.0, min(1.0, body.get("failureRate", 0))))
    faults["delayMs"] = int(max(0, min(30_000, body.get("delayMs", 0))))
    faults["status"] = int(body.get("status", 503))
    return faults


@app.post("/_mock/reset")
def reset():
    with _lock:
        for t in TYPES:
            store[t].clear()
        faults.update({"failureRate": 0.0, "delayMs": 0, "status": 503})
        _seed()
        _persist()
    return {"reset": True}


@app.get("/_mock/stats")
def stats():
    return {t: len(v) for t, v in store.items()} | {"faults": faults}


@app.get("/health")
def health():
    return {"status": "ok"}
