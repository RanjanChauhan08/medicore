from datetime import UTC, datetime, timedelta

import pytest

from app import reports
from app.stats import median, percentile, rate


def test_percentiles_match_hand_calculation():
    assert median([5, 1, 3]) == 3
    assert median([1, 2, 3, 4]) == 2.5
    assert percentile([10, 20, 30, 40, 50], 90) == 46.0
    assert percentile([7], 90) == 7
    assert percentile([], 50) is None
    with pytest.raises(ValueError):
        percentile([1], 101)


def test_rate_is_none_without_denominator():
    assert rate(1, 4) == 0.25
    assert rate(0, 0) is None


def appt(pid, status, minutes=15, name="Dr A", dept="GEN"):
    return {"providerId": pid, "providerName": name, "department": dept, "status": status, "minutes": minutes}


def test_utilization_excludes_cancelled_and_no_show_minutes():
    out = reports.utilization(
        [
            appt("p1", "completed"),
            appt("p1", "completed"),
            appt("p1", "cancelled"),
            appt("p1", "no_show"),
            appt("p2", "booked", 30, "Dr B", "CARD"),
        ],
        [{"providerId": "p1", "availableMinutes": 60}, {"providerId": "p2", "availableMinutes": 0}],
    )
    p1 = next(p for p in out["providers"] if p["providerId"] == "p1")
    assert p1["bookedMinutes"] == 30
    assert p1["utilization"] == 0.5
    assert p1["noShowRate"] == round(1 / 3, 4)
    assert p1["cancellationRate"] == 0.25
    p2 = next(p for p in out["providers"] if p["providerId"] == "p2")
    assert p2["utilization"] is None  # no scheduled time: undefined, not 0 or infinity


def test_wait_times_ignore_impossible_timings():
    t = datetime(2026, 11, 2, 9, tzinfo=UTC)
    visits = [
        {"department": "GEN", "scheduledStart": t, "checkedInAt": t - timedelta(minutes=10), "seenAt": t + timedelta(minutes=5)},
        {"department": "GEN", "scheduledStart": t, "checkedInAt": t, "seenAt": t + timedelta(minutes=25)},
        {"department": "GEN", "scheduledStart": t, "checkedInAt": t, "seenAt": None},
        {"department": "GEN", "scheduledStart": t, "checkedInAt": t, "seenAt": t - timedelta(minutes=5)},
    ]
    out = reports.wait_times(visits)
    assert out["excludedVisits"] == 2
    assert out["departments"][0]["medianWaitMinutes"] == 20.0


def test_lab_turnaround_and_overdue():
    t = datetime(2026, 11, 2, 8, tzinfo=UTC)
    base = {"testCode": "GLU", "testName": "Glucose", "priority": "routine", "targetHours": 4}
    orders = [
        {**base, "status": "verified", "orderedAt": t, "collectedAt": t + timedelta(minutes=30), "resultedAt": t + timedelta(hours=2)},
        {**base, "status": "verified", "orderedAt": t, "collectedAt": t + timedelta(minutes=10), "resultedAt": t + timedelta(hours=6)},
        {**base, "status": "ordered", "orderedAt": t},
    ]
    out = reports.lab_turnaround(orders, t + timedelta(hours=5))
    g = out["tests"][0]
    assert g["resulted"] == 2 and g["medianHours"] == 4.0 and g["withinTarget"] == 0.5
    assert g["open"] == 1 and g["overdue"] == 1


def test_population_suppresses_small_cells():
    patients = [{"ageYears": 30, "sex": "female", "city": "Pune", "visits": 1}] * 6 + [
        {"ageYears": 70, "sex": "male", "city": "Goa", "visits": 3}
    ]
    out = reports.population(patients, 5)
    band = next(r for r in out["ageSex"] if r["ageBand"] == "18-34")
    assert band["female"] == 6
    old = next(r for r in out["ageSex"] if r["ageBand"] == "65+")
    assert old["male"] == "<5"
    assert {"city": "Goa", "patients": "<5"} in out["cities"]
