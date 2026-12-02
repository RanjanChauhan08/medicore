import json
from pathlib import Path

from app.processing.cli import main
from app.processing.pipeline import process_appointments, process_labs

SAMPLES = Path(__file__).resolve().parent.parent / "samples"


def row(**kw):
    base = {
        "patient_ref": "SYN-1",
        "test_code": "GLU",
        "value": "90",
        "unit": "mg/dL",
        "collected_at": "2026-11-02T08:00:00+05:30",
        "resulted_at": "2026-11-02T10:00:00+05:30",
    }
    return {**base, **kw}


def test_valid_row_is_normalised_and_flagged():
    out = process_labs([row(value="7.2", unit="mmol/L")])
    rec = out["records"][0]
    assert rec["unit"] == "mg/dL" and rec["value"] == 129.715 and rec["flag"] == "high" and rec["converted"]
    assert rec["turnaroundHours"] == 2.0


def test_unit_spelling_is_tolerated_but_wrong_units_are_not():
    assert process_labs([row(unit=" MG/DL ")])["accepted"] == 1
    bad = process_labs([row(test_code="K", value="4", unit="mg/dL")])
    assert bad["quarantined"] == 1 and "not accepted" in bad["quarantine"][0]["reasons"][0]


def test_missing_and_malformed_values_are_quarantined_with_reasons():
    out = process_labs([row(value=""), row(value="NA"), row(value="abc"), row(value="nan"), row(test_code="ZZZ")])
    assert out["accepted"] == 0 and out["quarantined"] == 5
    assert out["missingByField"]["value"] == 2
    assert out["quarantine"][2]["row"] == 4


def test_implausible_values_naive_timestamps_and_duplicates():
    out = process_labs([row(test_code="HB", value="135", unit="g/dL"), row(collected_at="2026-11-02T08:00:00"), row(), row()])
    reasons = [q["reasons"][0] for q in out["quarantine"]]
    assert any("plausible" in r for r in reasons)
    assert any("time zone offset" in r for r in reasons)
    assert any("duplicate" in r for r in reasons)
    assert out["accepted"] == 1


def test_appointments_handle_time_zones_and_dst():
    rows = [
        {
            "appointment_id": "1",
            "provider": "Dr E",
            "department": "TELE",
            "scheduled_local": "2027-03-28T01:30",
            "timezone": "Europe/London",
            "status": "booked",
        },
        {
            "appointment_id": "2",
            "provider": "Dr E",
            "department": "TELE",
            "scheduled_local": "2026-07-01T09:00",
            "timezone": "Europe/London",
            "status": "booked",
        },
        {
            "appointment_id": "3",
            "provider": "Dr M",
            "department": "GEN",
            "scheduled_local": "2026-07-01T09:00",
            "timezone": "Asia/Kolkata",
            "status": "booked",
        },
        {
            "appointment_id": "4",
            "provider": "Dr M",
            "department": "GEN",
            "scheduled_local": "2026-07-01T09:00",
            "timezone": "Nowhere/City",
            "status": "booked",
        },
    ]
    out = process_appointments(rows)
    assert "daylight-saving gap" in out["quarantine"][0]["reasons"][0]
    utc = {r["appointmentId"]: r["scheduledUtc"] for r in out["records"]}
    assert utc["2"] == "2026-07-01T08:00:00+00:00"  # BST is UTC+1
    assert utc["3"] == "2026-07-01T03:30:00+00:00"  # IST is UTC+5:30
    assert "unknown time zone" in out["quarantine"][1]["reasons"][0]


def test_cli_on_sample_files(tmp_path, capsys):
    out = tmp_path / "report.json"
    code = main(["labs", str(SAMPLES / "labs.csv"), "--out", str(out)])
    assert code == 2  # some sample rows are deliberately bad
    report = json.loads(out.read_text())
    assert report["input"] == 19 and report["accepted"] == 10 and report["quarantined"] == 9
    assert main(["appointments", str(SAMPLES / "appointments.csv")]) == 2


def test_cli_rejects_missing_file():
    import pytest

    with pytest.raises(SystemExit):
        main(["labs", "does-not-exist.csv"])
