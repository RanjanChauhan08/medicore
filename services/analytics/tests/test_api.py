from datetime import UTC, datetime

from tests.conftest import make_token

PERIOD = {"from": "2026-11-01", "to": "2026-11-30"}


def test_health_and_metrics(client):
    assert client.get("/health").json() == {"status": "ok"}
    assert client.get("/ready").status_code == 200
    assert b"analytics_reports_total" in client.get("/metrics").content


def test_requires_a_valid_service_token(client):
    body = {"period": PERIOD, "appointments": [], "capacity": []}
    assert client.post("/v1/reports/utilization", json=body).status_code == 401
    bad_scope = {"Authorization": f"Bearer {make_token(scope='other')}"}
    assert client.post("/v1/reports/utilization", json=body, headers=bad_scope).json()["error"]["code"] == "FORBIDDEN"
    expired = {"Authorization": f"Bearer {make_token(exp=1)}"}
    assert client.post("/v1/reports/utilization", json=body, headers=expired).json()["error"]["code"] == "TOKEN_EXPIRED"


def test_utilization_endpoint(client, auth):
    body = {
        "period": PERIOD,
        "appointments": [{"providerId": "p1", "providerName": "Dr A", "department": "GEN", "status": "completed", "minutes": 15}],
        "capacity": [{"providerId": "p1", "availableMinutes": 60}],
    }
    r = client.post("/v1/reports/utilization", json=body, headers=auth)
    assert r.status_code == 200
    data = r.json()["data"]
    assert data["providers"][0]["utilization"] == 0.25
    assert "Not for diagnosis" in data["disclaimer"]


def test_validation_errors_are_field_level_and_safe(client, auth):
    r = client.post(
        "/v1/reports/utilization",
        json={"period": {"from": "2026-12-01", "to": "2026-11-01"}, "appointments": [], "capacity": []},
        headers=auth,
    )
    assert r.status_code == 422
    err = r.json()["error"]
    assert err["code"] == "VALIDATION_ERROR" and "requestId" in err
    r = client.post("/v1/reports/population", json={"patients": [{"ageYears": 200, "sex": "x", "city": "", "visits": -1}]}, headers=auth)
    assert r.status_code == 422 and len(r.json()["error"]["fields"]) >= 3
    r = client.post("/v1/reports/population", json={"patients": [], "minCellSize": 5, "extra": 1}, headers=auth)
    assert r.status_code == 422


def test_lab_turnaround_endpoint(client, auth):
    now = datetime(2026, 11, 2, 12, tzinfo=UTC).isoformat()
    body = {
        "period": PERIOD,
        "asOf": now,
        "orders": [
            {
                "testCode": "GLU",
                "testName": "Glucose",
                "priority": "routine",
                "status": "ordered",
                "targetHours": 4,
                "orderedAt": "2026-11-02T06:00:00Z",
            }
        ],
    }
    data = client.post("/v1/reports/lab-turnaround", json=body, headers=auth).json()["data"]
    assert data["tests"][0]["overdue"] == 1


def test_dataset_processing_endpoint(client, auth):
    rows = [
        {
            "patient_ref": "SYN-1",
            "test_code": "GLU",
            "value": "x",
            "unit": "mg/dL",
            "collected_at": "2026-11-02T08:00:00Z",
            "resulted_at": "2026-11-02T09:00:00Z",
        }
    ]
    data = client.post("/v1/datasets/labs/process", json={"rows": rows}, headers=auth).json()["data"]
    assert data["quarantined"] == 1


def test_request_id_is_echoed(client):
    r = client.get("/health", headers={"X-Request-Id": "abc12345-req"})
    assert r.headers["X-Request-Id"] == "abc12345-req"
