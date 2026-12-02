"""
Operational reports. They describe how the hospital runs (capacity, waiting, turnaround, who the
synthetic population is). They never interpret individual results, diagnose or recommend treatment.
"""

from collections import defaultdict
from datetime import datetime

from .stats import median, percentile, r1, rate

LIVE = {"booked", "checked_in", "in_progress", "completed"}


def utilization(appointments: list[dict], capacity: list[dict]) -> dict:
    cap = {c["providerId"]: c["availableMinutes"] for c in capacity}
    by_provider: dict[str, dict] = {}
    for a in appointments:
        p = by_provider.setdefault(
            a["providerId"],
            {
                "providerId": a["providerId"],
                "providerName": a["providerName"],
                "department": a["department"],
                "bookedMinutes": 0,
                "appointments": 0,
                "completed": 0,
                "cancelled": 0,
                "noShow": 0,
            },
        )
        p["appointments"] += 1
        if a["status"] in LIVE:
            p["bookedMinutes"] += a["minutes"]
        p["completed"] += a["status"] == "completed"
        p["cancelled"] += a["status"] == "cancelled"
        p["noShow"] += a["status"] == "no_show"
    providers = []
    for pid, p in sorted(by_provider.items(), key=lambda kv: kv[1]["providerName"]):
        available = cap.get(pid, 0)
        attended_or_missed = p["completed"] + p["noShow"]
        providers.append(
            {
                **p,
                "availableMinutes": available,
                "utilization": rate(p["bookedMinutes"], available),
                "cancellationRate": rate(p["cancelled"], p["appointments"]),
                "noShowRate": rate(p["noShow"], attended_or_missed),
            }
        )
    departments: dict[str, dict] = defaultdict(
        lambda: {"bookedMinutes": 0, "availableMinutes": 0, "appointments": 0, "noShow": 0, "completed": 0}
    )
    for p in providers:
        d = departments[p["department"]]
        for k in ("bookedMinutes", "availableMinutes", "appointments", "noShow", "completed"):
            d[k] += p[k]
    return {
        "providers": providers,
        "departments": [
            {
                "department": k,
                **v,
                "utilization": rate(v["bookedMinutes"], v["availableMinutes"]),
                "noShowRate": rate(v["noShow"], v["noShow"] + v["completed"]),
            }
            for k, v in sorted(departments.items())
        ],
        "totals": {
            "appointments": len(appointments),
            "bookedMinutes": sum(p["bookedMinutes"] for p in providers),
            "availableMinutes": sum(cap.values()),
        },
        "definitions": {
            "utilization": "booked minutes (excluding cancelled and no-show) / scheduled working minutes",
            "noShowRate": "no-shows / (completed + no-shows)",
        },
    }


def _minutes(a: datetime | None, b: datetime | None) -> float | None:
    return None if a is None or b is None else (b - a).total_seconds() / 60


def wait_times(visits: list[dict]) -> dict:
    """Wait = check-in to being seen (encounter start). Lateness = how far after the booked time the patient was seen."""
    groups: dict[str, dict[str, list[float]]] = defaultdict(lambda: {"wait": [], "late": []})
    excluded = 0
    for v in visits:
        wait = _minutes(v.get("checkedInAt"), v.get("seenAt"))
        if wait is None or wait < 0 or wait > 24 * 60:  # missing or impossible timings are counted, not used
            excluded += 1
            continue
        g = groups[v["department"]]
        g["wait"].append(wait)
        g["late"].append(_minutes(v["scheduledStart"], v["seenAt"]) or 0)
    rows = []
    all_waits: list[float] = []
    for dept, g in sorted(groups.items()):
        all_waits += g["wait"]
        rows.append(
            {
                "department": dept,
                "visits": len(g["wait"]),
                "medianWaitMinutes": r1(median(g["wait"])),
                "p90WaitMinutes": r1(percentile(g["wait"], 90)),
                "medianMinutesAfterBookedTime": r1(median(g["late"])),
            }
        )
    return {
        "departments": rows,
        "overall": {"visits": len(all_waits), "medianWaitMinutes": r1(median(all_waits)), "p90WaitMinutes": r1(percentile(all_waits, 90))},
        "excludedVisits": excluded,
    }


def lab_turnaround(orders: list[dict], as_of: datetime) -> dict:
    """Turnaround = order to result. Open orders past their target are reported as overdue."""
    by_test: dict[str, dict] = {}
    for o in orders:
        t = by_test.setdefault(
            o["testCode"],
            {
                "testCode": o["testCode"],
                "testName": o["testName"],
                "targetHours": o["targetHours"],
                "tat": [],
                "collect": [],
                "open": 0,
                "overdue": 0,
            },
        )
        if o.get("resultedAt"):
            t["tat"].append((o["resultedAt"] - o["orderedAt"]).total_seconds() / 3600)
            if o.get("collectedAt"):
                t["collect"].append((o["collectedAt"] - o["orderedAt"]).total_seconds() / 60)
        else:
            t["open"] += 1
            if (as_of - o["orderedAt"]).total_seconds() / 3600 > o["targetHours"]:
                t["overdue"] += 1
    rows = []
    for t in sorted(by_test.values(), key=lambda x: x["testCode"]):
        within = sum(1 for h in t["tat"] if h <= t["targetHours"])
        rows.append(
            {
                "testCode": t["testCode"],
                "testName": t["testName"],
                "targetHours": t["targetHours"],
                "resulted": len(t["tat"]),
                "medianHours": r1(median(t["tat"])),
                "p90Hours": r1(percentile(t["tat"], 90)),
                "withinTarget": rate(within, len(t["tat"])),
                "medianCollectionMinutes": r1(median(t["collect"])),
                "open": t["open"],
                "overdue": t["overdue"],
            }
        )
    return {"tests": rows, "asOf": as_of.isoformat()}


AGE_BANDS = [(0, 17, "0-17"), (18, 34, "18-34"), (35, 49, "35-49"), (50, 64, "50-64"), (65, 130, "65+")]


def _band(age: int) -> str:
    return next(label for lo, hi, label in AGE_BANDS if lo <= age <= hi)


def _suppress(count: int, k: int) -> int | str:
    """Small-cell suppression: counts below k are shown as '<k' so individuals cannot be singled out."""
    return count if count >= k else f"<{k}"


def population(patients: list[dict], k: int) -> dict:
    cells: dict[tuple[str, str], int] = defaultdict(int)
    cities: dict[str, int] = defaultdict(int)
    visits = [p["visits"] for p in patients]
    for p in patients:
        cells[(_band(p["ageYears"]), p["sex"])] += 1
        cities[p["city"]] += 1
    sexes = sorted({p["sex"] for p in patients})
    return {
        "patients": len(patients),
        "ageSex": [{"ageBand": label, **{s: _suppress(cells[(label, s)], k) for s in sexes}} for _, _, label in AGE_BANDS],
        "cities": [{"city": c, "patients": _suppress(n, k)} for c, n in sorted(cities.items(), key=lambda kv: (-kv[1], kv[0]))],
        "visitsPerPatient": {"median": median(visits), "p90": percentile(visits, 90)},
        "privacy": f"Counts below {k} are suppressed. All records are synthetic.",
    }
