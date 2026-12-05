"""Read-only calendar diagnostics for existing ingest targets."""
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo
from v75_calendar_policy import evaluate_calendar

def observe_target(target, now=None):
    now = now if now is not None else datetime.now(timezone.utc)
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("Observation time must be timezone-aware")
    if target is None:
        # Missing stored target is not evidence of an empty provider calendar.
        return {"status": "NO_STORED_TARGET", "nextCheckAt": None, "enforced": False}
    try:
        race_date = date.fromisoformat(target["raceDate"])
    except (ValueError, KeyError, TypeError):
        return {"status": "INVALID_TARGET_DATE", "nextCheckAt": None, "enforced": False}
    raw = target.get("scheduledStart")
    if raw:
        try:
            start = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            if start.astimezone(ZoneInfo("Europe/Oslo")).date() != race_date:
                raise ValueError("date mismatch")
            decision = evaluate_calendar(now, start)
        except (ValueError, TypeError, AttributeError):
            return {"status": "INVALID_START", "nextCheckAt": None, "enforced": False}
        return {"status": decision.status, "nextCheckAt": decision.next_check_at.isoformat(),
                "hoursToStart": decision.hours_to_start, "enforced": False}
    today = now.astimezone(ZoneInfo("Europe/Oslo")).date()
    status = "PAST_TARGET_DATE" if race_date < today else "START_UNKNOWN"
    return {"status": status, "nextCheckAt": None, "enforced": False}
