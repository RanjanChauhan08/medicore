"""Builds docs/api/medicore.postman_collection.json from apps/api/openapi.yaml.

Run from the repository root: python scripts/openapi_to_postman.py
"Sign in (run first)" stores the token (or, for staff, the MFA challenge) for every other request.
"""

import json
import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
spec = yaml.safe_load((ROOT / "apps/api/openapi.yaml").read_text(encoding="utf-8"))
# Path parameter {id} means a different thing in each folder; give each its own collection variable.
ID_VAR_BY_TAG = {
    "Patients": "patientId",
    "Consents": "patientId",
    "Encounters": "encounterId",
    "Prescriptions": "prescriptionId",
    "Labs": "labOrderId",
    "Appointments": "appointmentId",
    "Waiting list": "waitlistId",
    "Billing": "invoiceId",
    "Providers & schedules": "providerId",
    "FHIR": "patientId",
    "Administration": "userId",
}
# Paths whose {id} is not what their tag suggests.
ID_VAR_BY_PATH = {
    "/patients/{id}/encounters": "patientId",
    "/patients/{id}/prescriptions": "patientId",
    "/patients/{id}/lab-results": "patientId",
    "/appointments/{id}/encounter": "appointmentId",
    "/encounters/{id}/prescriptions": "encounterId",
    "/encounters/{id}/lab-orders": "encounterId",
    "/admin/jobs/failed/{id}/retry": "failedJobId",
}
CAPTURE = {  # list request -> variable filled from the first row, so the next requests just work
    "/patients": ("patientId", "id"),
    "/appointments": ("appointmentId", "id"),
    "/lab-orders": ("labOrderId", "id"),
    "/invoices": ("invoiceId", "id"),
    "/providers": ("providerId", "id"),
    "/waitlist": ("waitlistId", "id"),
    "/admin/users": ("userId", "id"),
}
EXAMPLE_BODIES = {
    ("post", "/auth/login"): {"email": "dr.mehta@medicore.test", "password": "Password123!"},
    ("post", "/auth/mfa/verify"): {"challengeId": "{{challengeId}}", "code": "{{devCode}}"},
    ("post", "/auth/refresh"): {"refreshToken": "{{refreshToken}}"},
    ("post", "/auth/reauth"): {"password": "Password123!"},
    ("post", "/appointments"): {"patientId": "{{patientId}}", "providerId": "{{providerId}}", "startsAt": "2026-12-15T10:30:00+05:30", "reason": "Follow-up"},
    ("post", "/appointments/{id}/cancel"): {"reason": "Patient request (demo)"},
    ("post", "/appointments/{id}/reschedule"): {"startsAt": "2026-12-15T11:00:00+05:30"},
    ("post", "/encounters/{id}/diagnoses"): {"code": "J06.9", "description": "Upper respiratory infection (synthetic)", "kind": "confirmed"},
    ("patch", "/encounters/{id}"): {"vitals": {"systolic": 120, "diastolic": 80, "heartRate": 72, "temperatureC": 36.9}},
    ("post", "/encounters/{id}/lab-orders"): {"testCode": "GLU", "priority": "routine"},
    ("post", "/lab-orders/{id}/collect"): {"accessionNumber": "ACC500001"},
    ("post", "/lab-orders/{id}/amend"): {"value": 5.1, "unit": "mmol/L", "reason": "Transcription error corrected (demo)"},
    ("post", "/patients/{id}/break-glass"): {"reason": "Emergency: patient unresponsive, treating doctor unavailable (demo)"},
    ("put", "/patients/{id}/consents/{type}"): {"status": "granted", "method": "in_person"},
    ("post", "/fhir/exports"): {"patientId": "{{patientId}}"},
    ("post", "/fhir/imports"): {"remotePatientId": "syn-pat-1"},
    ("post", "/invoices/{id}/payments"): {"amountMinor": 50000, "method": "card_simulated", "reference": "SIM-1"},
    ("post", "/invoices/{id}/void"): {"reason": "Duplicate (demo)"},
    ("post", "/waitlist"): {"patientId": "{{patientId}}", "departmentId": "{{departmentId}}", "earliestDate": "2026-12-10", "latestDate": "2026-12-24"},
}
IDEMPOTENT = {
    ("post", "/appointments"),
    ("post", "/patients"),
    ("post", "/invoices"),
    ("post", "/invoices/{id}/payments"),
    ("post", "/appointments/{id}/reschedule"),
}

SIGN_IN_SCRIPT = [
    "pm.test('signed in', () => pm.response.to.have.status(200));",
    "const d = pm.response.json().data;",
    "if (d.mfaRequired) { pm.collectionVariables.set('challengeId', d.challengeId); pm.collectionVariables.set('devCode', d.devCode || ''); }",
    "else { pm.collectionVariables.set('accessToken', d.accessToken); pm.collectionVariables.set('refreshToken', d.refreshToken); }",
]
REFRESH_SCRIPT = [
    "if (pm.response.code === 200) {",
    "  const d = pm.response.json().data;",
    "  pm.collectionVariables.set('accessToken', d.accessToken);",
    "  pm.collectionVariables.set('refreshToken', d.refreshToken);",
    "}",
]
SHAPE_SCRIPT = [
    "pm.test('has a request id', () => pm.expect(pm.response.headers.get('X-Request-Id')).to.be.ok);",
    "if (pm.response.code >= 400 && (pm.response.headers.get('Content-Type') || '').includes('json')) {",
    "  pm.test('error has the standard shape', () => {",
    "    const e = pm.response.json().error;",
    "    pm.expect(e.code).to.be.a('string');",
    "    pm.expect(e.message).to.be.a('string');",
    "  });",
    "}",
]


def to_postman_path(template: str, tag: str) -> tuple[str, list[str], list[dict]]:
    variables = []
    segments = []
    for seg in template.strip("/").split("/"):
        m = re.fullmatch(r"\{(\w+)\}", seg)
        if m:
            name = m.group(1)
            segments.append(f":{name}")
            var = ID_VAR_BY_PATH.get(template, ID_VAR_BY_TAG.get(tag)) if name == "id" else {"memberId": "careTeamMemberId", "type": None}.get(name, name)
            variables.append({"key": name, "value": "{{%s}}" % var if var else "data_sharing"})
        else:
            segments.append(seg)
    return "{{baseUrl}}/" + "/".join(segments), ["{{baseUrl}}", *segments], variables


folders: dict[str, list] = {}
for template, ops in spec["paths"].items():
    for method in ("get", "post", "put", "patch", "delete"):
        op = ops.get(method)
        if not op:
            continue
        tag = op.get("tags", ["Other"])[0]
        raw, path, variables = to_postman_path(template, tag)
        request: dict = {"method": method.upper(), "header": [], "url": {"raw": raw, "host": [path[0]], "path": path[1:], "variable": variables}}
        name = op.get("summary", f"{method.upper()} {template}")
        item: dict = {"name": name, "request": request}
        content = (op.get("requestBody") or {}).get("content", {}).get("application/json", {})
        body = EXAMPLE_BODIES.get((method, template), content.get("example"))
        if body is None and op.get("requestBody"):
            body = {}
        if body is not None:
            request["header"].append({"key": "Content-Type", "value": "application/json"})
            request["body"] = {"mode": "raw", "raw": json.dumps(body, indent=2, default=str), "options": {"raw": {"language": "json"}}}
        if (method, template) in IDEMPOTENT:
            request["header"].append({"key": "Idempotency-Key", "value": "{{$guid}}"})
        if op.get("security") == []:
            request["auth"] = {"type": "noauth"}
        if (method, template) == ("post", "/auth/login"):
            item["name"] = "Sign in (run first)"
            item["event"] = [{"listen": "test", "script": {"type": "text/javascript", "exec": SIGN_IN_SCRIPT}}]
        if (method, template) == ("post", "/auth/mfa/verify"):
            item["event"] = [{"listen": "test", "script": {"type": "text/javascript", "exec": REFRESH_SCRIPT}}]
        if (method, template) == ("post", "/auth/refresh"):
            item["event"] = [{"listen": "test", "script": {"type": "text/javascript", "exec": REFRESH_SCRIPT}}]
        if method == "get" and template in CAPTURE:
            var, field = CAPTURE[template]
            item["event"] = [
                {
                    "listen": "test",
                    "script": {
                        "type": "text/javascript",
                        "exec": [
                            "const rows = (pm.response.json() || {}).data || [];",
                            f"if (rows.length) pm.collectionVariables.set('{var}', rows[0].{field});",
                        ],
                    },
                }
            ]
        if (method, template) == ("get", "/departments"):
            item["event"] = [
                {
                    "listen": "test",
                    "script": {
                        "type": "text/javascript",
                        "exec": [
                            "const rows = (pm.response.json() || {}).data || [];",
                            "if (rows.length) pm.collectionVariables.set('departmentId', rows[0].id);",
                        ],
                    },
                }
            ]
        folders.setdefault(tag, []).append(item)

collection = {
    "info": {
        "name": "MediCore API (synthetic data)",
        "description": "Generated from apps/api/openapi.yaml by scripts/openapi_to_postman.py. 1) Run 'Sign in (run first)' (change the email to try another role; all demo accounts use Password123!). 2) Staff accounts then run 'Complete sign-in with the 6-digit code' (uses the saved challengeId and devCode). 3) List requests (patients, appointments, lab orders, invoices, providers) store the first id in a variable used by the detail requests. Idempotency-Key headers use a fresh {{$guid}}; reuse a fixed value to see a replay.",
        "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    "auth": {"type": "bearer", "bearer": [{"key": "token", "value": "{{accessToken}}", "type": "string"}]},
    "event": [{"listen": "test", "script": {"type": "text/javascript", "exec": SHAPE_SCRIPT}}],
    "variable": [
        {"key": k, "value": v}
        for k, v in [
            ("baseUrl", "http://localhost:4200/api/v1"),
            ("accessToken", ""),
            ("refreshToken", ""),
            ("challengeId", ""),
            ("devCode", ""),
            ("patientId", ""),
            ("providerId", ""),
            ("departmentId", ""),
            ("appointmentId", ""),
            ("encounterId", ""),
            ("prescriptionId", ""),
            ("labOrderId", ""),
            ("invoiceId", ""),
            ("waitlistId", ""),
            ("userId", ""),
            ("careTeamMemberId", ""),
            ("failedJobId", ""),
        ]
    ],
    "item": [{"name": tag, "item": items} for tag, items in folders.items()],
}
out = ROOT / "docs/api/medicore.postman_collection.json"
out.write_text(json.dumps(collection, indent=2) + "\n", encoding="utf-8")
print(f"wrote {out.relative_to(ROOT)}: {sum(len(f['item']) for f in collection['item'])} requests in {len(folders)} folders")
