"""
Validation and reporting for two synthetic datasets. Every input row ends up either in `records`
(clean, normalised) or in `quarantine` (with its row number and every reason it failed) - nothing is
silently dropped or guessed. Values never reach a log line.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import UTC, datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from ..stats import median, percentile, r1, rate
from .reference import CATALOGUE, resolve_unit

LAB_FIELDS = ("patient_ref", "test_code", "value", "unit", "collected_at", "resulted_at")
APPT_FIELDS = ("appointment_id", "provider", "department", "scheduled_local", "timezone", "status")
APPT_STATUSES = {"completed", "cancelled", "no_show", "booked"}


def _blank(v: str | None) -> bool:
    return v is None or str(v).strip() == "" or str(v).strip().upper() in {"NA", "N/A", "NULL", "NONE", "-"}


def _parse_instant(raw: str) -> datetime:
    """ISO 8601 with an offset (Z or +05:30). Naive timestamps are rejected: the zone would be a guess."""
    dt = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
    if dt.tzinfo is None:
        raise ValueError("timestamp has no time zone offset")
    return dt.astimezone(UTC)


def _flag(value: float, low: float | None, high: float | None) -> str:
    if low is not None and value < low:
        return "low"
    if high is not None and value > high:
        return "high"
    return "normal"


def process_labs(rows: list[dict[str, str | None]]) -> dict:
    records: list[dict] = []
    quarantine: list[dict] = []
    missing = Counter()
    seen: set[tuple] = set()
    for i, row in enumerate(rows, start=2):  # row 1 is the CSV header
        reasons: list[str] = []
        for f in LAB_FIELDS:
            if _blank(row.get(f)):
                missing[f] += 1
                reasons.append(f"missing {f}")
        code = (row.get("test_code") or "").strip().upper()
        test = CATALOGUE.get(code)
        if code and not test:
            reasons.append(f"unknown test code {code!r}")
        value = None
        if not _blank(row.get("value")):
            try:
                value = float(str(row["value"]).strip())
                if value != value or value in (float("inf"), float("-inf")):
                    raise ValueError
            except ValueError:
                reasons.append("value is not a number")
        canonical = None
        if test and not _blank(row.get("unit")):
            canonical = resolve_unit(test, str(row["unit"]))
            if canonical is None:
                accepted = " or ".join([test.unit, *test.conversions])
                reasons.append(f"unit {row['unit']!r} not accepted for {code} (use {accepted})")
        collected = resulted = None
        for f in ("collected_at", "resulted_at"):
            if not _blank(row.get(f)):
                try:
                    dt = _parse_instant(str(row[f]))
                    collected, resulted = (dt, resulted) if f == "collected_at" else (collected, dt)
                except ValueError as exc:
                    reasons.append(f"{f}: {exc}")
        if collected and resulted and resulted < collected:
            reasons.append("resulted_at is before collected_at")
        converted = None
        if test and value is not None and canonical:
            converted = round(value * canonical[1], 3)
            lo, hi = test.plausible
            if not lo <= converted <= hi:
                reasons.append(f"value {converted} {test.unit} outside plausible range {lo}-{hi}")
        key = (str(row.get("patient_ref", "")).strip(), code, collected)
        if not reasons and key in seen:
            reasons.append("duplicate of an earlier row (same patient, test and collection time)")
        if reasons:
            quarantine.append({"row": i, "reasons": reasons})
            continue
        seen.add(key)
        assert test and collected and resulted and converted is not None
        records.append(
            {
                "patientRef": key[0],
                "testCode": code,
                "value": converted,
                "unit": test.unit,
                "converted": canonical[1] != 1.0,
                "flag": _flag(converted, test.ref_low, test.ref_high),
                "collectedAt": collected.isoformat(),
                "resultedAt": resulted.isoformat(),
                "turnaroundHours": round((resulted - collected).total_seconds() / 3600, 2),
            }
        )
    by_test: dict[str, list[dict]] = defaultdict(list)
    for r in records:
        by_test[r["testCode"]].append(r)
    summary = []
    for code, rs in sorted(by_test.items()):
        vals = [r["value"] for r in rs]
        tat = [r["turnaroundHours"] for r in rs]
        t = CATALOGUE[code]
        summary.append(
            {
                "testCode": code,
                "testName": t.name,
                "unit": t.unit,
                "count": len(rs),
                "min": min(vals),
                "max": max(vals),
                "median": round(median(vals), 3),
                "outsideReferenceRate": rate(sum(r["flag"] != "normal" for r in rs), len(rs)),
                "medianTurnaroundHours": r1(median(tat)),
                "p90TurnaroundHours": r1(percentile(tat, 90)),
                "withinTargetRate": rate(sum(h <= t.target_hours for h in tat), len(tat)),
                "convertedFromAlternateUnit": sum(r["converted"] for r in rs),
            }
        )
    return {
        "input": len(rows),
        "accepted": len(records),
        "quarantined": len(quarantine),
        "missingByField": dict(missing),
        "summary": summary,
        "records": records,
        "quarantine": quarantine,
    }


def _local_to_utc(local: str, zone: str) -> datetime:
    """Interprets a wall-clock time in its zone. Times inside a DST gap do not exist and are rejected;
    ambiguous times (DST fall-back) use the first occurrence (fold=0)."""
    naive = datetime.fromisoformat(local.strip())
    if naive.tzinfo is not None:
        raise ValueError("scheduled_local must not carry an offset; the timezone column gives the zone")
    tz = ZoneInfo(zone)
    aware = naive.replace(tzinfo=tz, fold=0)
    round_trip = aware.astimezone(UTC).astimezone(tz).replace(tzinfo=None)
    if round_trip != naive:
        raise ValueError(f"{local} does not exist in {zone} (daylight-saving gap)")
    return aware.astimezone(UTC)


def process_appointments(rows: list[dict[str, str | None]]) -> dict:
    records: list[dict] = []
    quarantine: list[dict] = []
    ids: set[str] = set()
    missing = Counter()
    for i, row in enumerate(rows, start=2):
        reasons: list[str] = []
        for f in APPT_FIELDS:
            if _blank(row.get(f)):
                missing[f] += 1
                reasons.append(f"missing {f}")
        status = (row.get("status") or "").strip().lower()
        if status and status not in APPT_STATUSES:
            reasons.append(f"unknown status {status!r}")
        start = None
        if not _blank(row.get("scheduled_local")) and not _blank(row.get("timezone")):
            try:
                start = _local_to_utc(str(row["scheduled_local"]), str(row["timezone"]).strip())
            except ZoneInfoNotFoundError:
                reasons.append(f"unknown time zone {row['timezone']!r}")
            except ValueError as exc:
                reasons.append(f"scheduled_local: {exc}")
        wait = None
        if status == "completed":
            try:
                checked = _parse_instant(str(row.get("checked_in_at") or ""))
                seen = _parse_instant(str(row.get("seen_at") or ""))
                wait = (seen - checked).total_seconds() / 60
                if wait < 0:
                    reasons.append("seen_at is before checked_in_at")
            except ValueError:
                reasons.append("completed visits need checked_in_at and seen_at with offsets")
        aid = str(row.get("appointment_id") or "").strip()
        if aid and aid in ids:
            reasons.append(f"duplicate appointment_id {aid!r}")
        if reasons:
            quarantine.append({"row": i, "reasons": reasons})
            continue
        ids.add(aid)
        records.append(
            {
                "appointmentId": aid,
                "provider": str(row["provider"]).strip(),
                "department": str(row["department"]).strip(),
                "status": status,
                "scheduledUtc": start.isoformat() if start else None,
                "waitMinutes": wait,
            }
        )
    providers: dict[str, dict] = {}
    for r in records:
        p = providers.setdefault(
            r["provider"],
            {
                "provider": r["provider"],
                "department": r["department"],
                "total": 0,
                "completed": 0,
                "cancelled": 0,
                "no_show": 0,
                "booked": 0,
                "waits": [],
            },
        )
        p["total"] += 1
        p[r["status"]] += 1
        if r["waitMinutes"] is not None:
            p["waits"].append(r["waitMinutes"])
    report = [
        {
            "provider": p["provider"],
            "department": p["department"],
            "appointments": p["total"],
            "completed": p["completed"],
            "cancelled": p["cancelled"],
            "noShows": p["no_show"],
            "noShowRate": rate(p["no_show"], p["completed"] + p["no_show"]),
            "medianWaitMinutes": r1(median(p["waits"])),
        }
        for p in sorted(providers.values(), key=lambda x: x["provider"])
    ]
    return {
        "input": len(rows),
        "accepted": len(records),
        "quarantined": len(quarantine),
        "missingByField": dict(missing),
        "providers": report,
        "records": records,
        "quarantine": quarantine,
    }
