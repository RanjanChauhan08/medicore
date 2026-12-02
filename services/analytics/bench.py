"""
Performance and correctness benchmark for the processing pipeline and reports.

    python bench.py            # 100,000 synthetic lab rows + 50,000 appointments

Correctness: the median/percentile helpers are checked against hand-computed values first, then
throughput is measured. Results are written to samples/bench-result.json.
"""

import json
import random
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path

from app import reports
from app.processing.pipeline import process_appointments, process_labs
from app.stats import median, percentile

assert median([1, 3, 2]) == 2 and median([1, 2, 3, 4]) == 2.5
assert percentile([10, 20, 30, 40, 50], 90) == 46.0
assert percentile([], 50) is None

rng = random.Random(7)
base = datetime(2026, 11, 1, 8, tzinfo=UTC)
tests = [("GLU", "mg/dL", 70, 140), ("GLU", "mmol/L", 3.9, 7.8), ("HB", "g/dL", 10, 17), ("K", "mmol/L", 3, 6), ("CREA", "umol/L", 50, 130)]
labs = []
for i in range(100_000):
    code, unit, lo, hi = rng.choice(tests)
    c = base + timedelta(minutes=i)
    labs.append(
        {
            "patient_ref": f"SYN-{i}",
            "test_code": code,
            "value": f"{rng.uniform(lo, hi):.1f}",
            "unit": unit,
            "collected_at": c.isoformat(),
            "resulted_at": (c + timedelta(hours=rng.uniform(0.5, 8))).isoformat(),
        }
    )
for i in range(0, 100_000, 50):  # 2% malformed on purpose
    labs[i]["value"] = "n/a"

appts = []
for i in range(50_000):
    s = base + timedelta(minutes=15 * i)
    status = rng.choices(["completed", "cancelled", "no_show"], [80, 12, 8])[0]
    row = {
        "appointment_id": f"A-{i}",
        "provider": f"Dr {i % 20}",
        "department": f"D{i % 4}",
        "scheduled_local": s.strftime("%Y-%m-%dT%H:%M"),
        "timezone": "Asia/Kolkata",
        "status": status,
        "checked_in_at": "",
        "seen_at": "",
    }
    if status == "completed":
        row["checked_in_at"] = s.isoformat()
        row["seen_at"] = (s + timedelta(minutes=rng.randint(0, 60))).isoformat()
    appts.append(row)

out = {}
t = time.perf_counter()
r = process_labs(labs)
out["labs"] = {"rows": len(labs), "seconds": round(time.perf_counter() - t, 3), "accepted": r["accepted"], "quarantined": r["quarantined"]}
assert r["quarantined"] == 2_000, r["quarantined"]
t = time.perf_counter()
r = process_appointments(appts)
out["appointments"] = {"rows": len(appts), "seconds": round(time.perf_counter() - t, 3), "accepted": r["accepted"]}
t = time.perf_counter()
reports.population(
    [
        {
            "ageYears": rng.randint(0, 99),
            "sex": rng.choice(["female", "male"]),
            "city": f"C{rng.randint(1, 30)}",
            "visits": rng.randint(0, 9),
        }
        for _ in range(200_000)
    ],
    5,
)
out["population"] = {"rows": 200_000, "seconds": round(time.perf_counter() - t, 3)}
for v in out.values():
    v["rowsPerSecond"] = int(v["rows"] / max(v["seconds"], 1e-6))
Path("samples/bench-result.json").write_text(json.dumps(out, indent=2))
print(json.dumps(out, indent=2))
