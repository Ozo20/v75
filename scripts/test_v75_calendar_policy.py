import unittest
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from v75_calendar_policy import evaluate_calendar

class CalendarPolicyTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 2, 12, tzinfo=timezone.utc)

    def test_no_target_and_reactivation(self):
        self.assertEqual(evaluate_calendar(self.now, None).status, "NO_TARGET")
        self.assertEqual(evaluate_calendar(self.now, None).next_check_at, self.now + timedelta(hours=6))
        self.assertEqual(evaluate_calendar(self.now, self.now + timedelta(days=3)).status, "UPCOMING")

    def test_unavailable_is_not_empty(self):
        self.assertEqual(evaluate_calendar(self.now, None, calendar_available=False).status, "CALENDAR_UNAVAILABLE")

    def test_boundaries(self):
        for hours, status, interval in [(100,"UPCOMING",6),(72,"UPCOMING",3),(24,"ACTIVE_WINDOW",1),(0,"START_REACHED",0.25),(-1,"START_REACHED",0.25)]:
            with self.subTest(hours=hours):
                result = evaluate_calendar(self.now, self.now + timedelta(hours=hours))
                self.assertEqual(result.status, status)
                self.assertEqual(result.next_check_at, self.now + timedelta(hours=interval))

    def test_never_skip_boundary(self):
        result = evaluate_calendar(self.now, self.now + timedelta(hours=73))
        self.assertEqual(result.next_check_at, self.now + timedelta(hours=1))

    def test_dst(self):
        oslo = ZoneInfo("Europe/Oslo")
        now = datetime(2026, 3, 29, 1, tzinfo=oslo)
        start = datetime(2026, 3, 29, 4, tzinfo=oslo)
        self.assertEqual(evaluate_calendar(now, start).hours_to_start, 2)

    def test_naive_rejected(self):
        with self.assertRaises(ValueError):
            evaluate_calendar(self.now, datetime(2026, 12, 3))

if __name__ == "__main__":
    unittest.main()
