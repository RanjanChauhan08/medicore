"""Reference metadata for lab tests: canonical unit, accepted alternatives (with conversion factors),
reference range and the physically plausible range. Mirrors the API's lab_tests catalogue."""

from dataclasses import dataclass, field


@dataclass(frozen=True)
class TestRef:
    code: str
    name: str
    unit: str
    ref_low: float | None
    ref_high: float | None
    plausible: tuple[float, float]
    target_hours: int
    # alternative unit -> factor to multiply by to get the canonical unit
    conversions: dict[str, float] = field(default_factory=dict)


CATALOGUE: dict[str, TestRef] = {
    t.code: t
    for t in [
        TestRef("GLU", "Glucose (fasting)", "mg/dL", 70, 99, (5, 2000), 4, {"mmol/L": 18.016}),
        TestRef("HB", "Haemoglobin", "g/dL", 12, 17, (1, 25), 4, {"g/L": 0.1}),
        TestRef("K", "Potassium", "mmol/L", 3.5, 5.1, (0.5, 15), 4, {"mEq/L": 1.0}),
        TestRef("CREA", "Creatinine", "mg/dL", 0.6, 1.3, (0.05, 30), 6, {"umol/L": 0.0113, "µmol/L": 0.0113}),
        TestRef("TSH", "Thyroid stimulating hormone", "mIU/L", 0.4, 4.0, (0.001, 150), 24, {"uIU/mL": 1.0, "µIU/mL": 1.0}),
        TestRef("CRP", "C-reactive protein", "mg/L", 0, 5, (0, 500), 6, {"mg/dL": 10.0}),
        TestRef("HBA1C", "Haemoglobin A1c", "%", 4, 5.6, (2, 20), 48, {}),
    ]
}


def normalise_unit(raw: str) -> str:
    """Case-insensitive, whitespace-tolerant unit spelling ('MG/DL ' -> 'mg/dL' style matching key)."""
    return raw.strip().replace(" ", "").lower()


def resolve_unit(test: TestRef, raw: str) -> tuple[str, float] | None:
    """Returns (canonical unit, factor) if raw is the canonical unit or an accepted alternative."""
    key = normalise_unit(raw)
    if key == normalise_unit(test.unit):
        return test.unit, 1.0
    for alt, factor in test.conversions.items():
        if key == normalise_unit(alt):
            return test.unit, factor
    return None
