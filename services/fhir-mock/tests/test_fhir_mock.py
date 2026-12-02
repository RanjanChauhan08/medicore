import pytest
from fastapi.testclient import TestClient

from app.main import app

PATIENT = {
    "resourceType": "Patient",
    "identifier": [{"system": "urn:medicore:id", "value": "p-1"}],
    "name": [{"family": "Test", "given": ["A"]}],
    "birthDate": "1990-01-01",
}


@pytest.fixture
def c():
    with TestClient(app) as client:
        client.post("/_mock/reset")
        yield client


def test_metadata(c):
    assert c.get("/fhir/metadata").json()["fhirVersion"] == "4.0.1"


def test_conditional_update_is_idempotent_and_versions(c):
    r1 = c.put("/fhir/Patient?identifier=urn:medicore:id|p-1", json=PATIENT)
    assert r1.status_code == 201
    r2 = c.put("/fhir/Patient?identifier=urn:medicore:id|p-1", json={**PATIENT, "gender": "female"})
    assert r2.status_code == 200
    assert r2.json()["id"] == r1.json()["id"]
    assert r2.json()["meta"]["versionId"] == "2"
    assert r2.headers["etag"] == 'W/"2"'
    bundle = c.get("/fhir/Patient?identifier=urn:medicore:id|p-1").json()
    assert bundle["total"] == 1


def test_validation_returns_operation_outcome(c):
    r = c.post("/fhir/Observation", json={"resourceType": "Observation", "status": "final"})
    assert r.status_code == 422
    assert r.json()["resourceType"] == "OperationOutcome"
    assert "subject" in r.json()["issue"][0]["diagnostics"]
    assert c.post("/fhir/Appointment", json={"resourceType": "Appointment", "status": "maybe", "participant": [{}]}).status_code == 422
    assert c.get("/fhir/Medication/1").status_code == 404


def test_read_and_search_by_subject(c):
    pid = c.post("/fhir/Patient", json=PATIENT).json()["id"]
    obs = {"resourceType": "Observation", "status": "final", "code": {"text": "Glucose"}, "subject": {"reference": f"Patient/{pid}"}}
    c.post("/fhir/Observation", json=obs)
    assert c.get(f"/fhir/Observation?subject=Patient/{pid}").json()["total"] == 1
    assert c.get("/fhir/Patient/syn-pat-1").json()["name"][0]["family"] == "Varghese"
    assert c.get("/fhir/Patient/nope").status_code == 404


def test_conditional_create(c):
    a = c.post("/fhir/Patient", json=PATIENT, headers={"If-None-Exist": "identifier=urn:medicore:id|p-1"})
    b = c.post("/fhir/Patient", json=PATIENT, headers={"If-None-Exist": "identifier=urn:medicore:id|p-1"})
    assert a.status_code == 201 and b.status_code == 200 and a.json()["id"] == b.json()["id"]


def test_fault_injection(c):
    assert c.get("/fhir/Patient/syn-pat-1", headers={"X-Mock-Fail": "503"}).status_code == 503
    c.post("/_mock/faults", json={"failureRate": 1, "status": 500})
    assert c.get("/fhir/Patient/syn-pat-1").status_code == 500
    c.post("/_mock/faults", json={"failureRate": 0})
    assert c.get("/fhir/Patient/syn-pat-1").status_code == 200
