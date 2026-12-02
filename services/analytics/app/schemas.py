"""Request contracts. Strict types and ranges: malformed input is rejected with field-level errors."""

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Period(Strict):
    model_config = ConfigDict(extra="forbid")
    from_: date = Field(alias="from")
    to: date

    @model_validator(mode="after")
    def ordered(self):
        if self.to < self.from_:
            raise ValueError("'to' must be on or after 'from'")
        return self


AppointmentStatus = Literal["booked", "checked_in", "in_progress", "completed", "cancelled", "no_show"]


class AppointmentRow(Strict):
    providerId: str = Field(min_length=1, max_length=64)
    providerName: str = Field(min_length=1, max_length=120)
    department: str = Field(min_length=1, max_length=80)
    status: AppointmentStatus
    minutes: int = Field(gt=0, le=240)


class Capacity(Strict):
    providerId: str = Field(min_length=1, max_length=64)
    availableMinutes: int = Field(ge=0)


class UtilizationRequest(Strict):
    period: Period
    appointments: list[AppointmentRow] = Field(max_length=200_000)
    capacity: list[Capacity] = Field(max_length=10_000)


class Visit(Strict):
    department: str = Field(min_length=1, max_length=80)
    scheduledStart: datetime
    checkedInAt: datetime | None = None
    seenAt: datetime | None = None


class WaitTimeRequest(Strict):
    period: Period
    visits: list[Visit] = Field(max_length=200_000)


class LabOrderRow(Strict):
    testCode: str = Field(pattern=r"^[A-Z0-9]{1,12}$")
    testName: str = Field(min_length=1, max_length=120)
    priority: Literal["routine", "urgent", "stat"]
    status: Literal["ordered", "collected", "in_progress", "resulted", "verified"]
    targetHours: int = Field(gt=0, le=720)
    orderedAt: datetime
    collectedAt: datetime | None = None
    resultedAt: datetime | None = None
    verifiedAt: datetime | None = None


class TurnaroundRequest(Strict):
    period: Period
    asOf: datetime
    orders: list[LabOrderRow] = Field(max_length=200_000)


class PatientRow(Strict):
    ageYears: int = Field(ge=0, le=130)
    sex: Literal["female", "male", "other", "unknown"]
    city: str = Field(min_length=1, max_length=80)
    visits: int = Field(ge=0)


class PopulationRequest(Strict):
    patients: list[PatientRow] = Field(min_length=1, max_length=500_000)
    minCellSize: int = Field(default=5, ge=3, le=20)


class DatasetRequest(Strict):
    """Raw rows (as from a CSV) for the clinical data processing pipeline: values arrive as strings."""

    rows: list[dict[str, str | None]] = Field(max_length=200_000)
