"""Small, dependency-free statistics used by the reports (exact and easy to verify by hand)."""

from collections.abc import Sequence


def percentile(values: Sequence[float], p: float) -> float | None:
    """Linear-interpolated percentile (same as numpy's default). p in [0, 100]. None for no data."""
    if not values:
        return None
    if not 0 <= p <= 100:
        raise ValueError("p must be between 0 and 100")
    data = sorted(values)
    if len(data) == 1:
        return float(data[0])
    rank = (len(data) - 1) * p / 100
    lo = int(rank)
    hi = min(lo + 1, len(data) - 1)
    return float(data[lo] + (data[hi] - data[lo]) * (rank - lo))


def median(values: Sequence[float]) -> float | None:
    return percentile(values, 50)


def rate(part: int, whole: int) -> float | None:
    """Proportion rounded to 4 places; None when the denominator is zero (not 0, which would mislead)."""
    return round(part / whole, 4) if whole else None


def r1(v: float | None) -> float | None:
    return None if v is None else round(v, 1)
