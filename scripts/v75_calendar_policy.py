"""Pure calendar policy; no network, storage or scheduling side effects."""
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

@dataclass(frozen=True)
class CalendarDecision:
    status: str
    next_check_at: datetime
    hours_to_start: float | None

def _utc(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("Calendar timestamps must be timezone-aware")
    return value.astimezone(timezone.utc)

def evaluate_calendar(now: datetime, scheduled_start: datetime | None,
                      *, calendar_available: bool = True) -> CalendarDecision:
    now = _utc(now)
    if not calendar_available:
        return CalendarDecision("CALENDAR_UNAVAILABLE", now + timedelta(minutes=15), None)
    if scheduled_start is None:
        return CalendarDecision("NO_TARGET", now + timedelta(hours=6), None)
    start = _utc(scheduled_start)
    remaining = (start - now).total_seconds() / 3600
    if remaining <= 0:
        # Scheduled start is not proof of race completion.
        return CalendarDecision("START_REACHED", now + timedelta(minutes=15), remaining)
    if remaining > 72:
        interval = timedelta(hours=6)
        status = "UPCOMING"
    elif remaining > 24:
        interval = timedelta(hours=3)
        status = "UPCOMING"
    else:
        interval = timedelta(hours=1)
        status = "ACTIVE_WINDOW"
    boundary = start - timedelta(hours=72 if remaining > 72 else 24 if remaining > 24 else 0)
    return CalendarDecision(status, min(now + interval, boundary), remaining)
