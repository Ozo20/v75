import unittest
import json
from unittest.mock import Mock
from datetime import datetime, timezone
from unittest.mock import patch
from v75_calendar_observation import observe_target
import run_hest_market_cloud_ingest as market
import run_hest_stalltips_cloud_ingest as stalltips

class CalendarObservationTests(unittest.TestCase):
    now = datetime(2026, 12, 5, 12, tzinfo=timezone.utc)

    def test_missing_target(self):
        self.assertEqual(observe_target(None, self.now)["status"], "NO_STORED_TARGET")

    def test_past_date(self):
        self.assertEqual(observe_target({"raceDate":"2026-12-04"}, self.now)["status"], "PAST_TARGET_DATE")

    def test_unknown_start(self):
        self.assertEqual(observe_target({"raceDate":"2026-12-05"}, self.now)["status"], "START_UNKNOWN")

    def test_known_start(self):
        result = observe_target({"raceDate":"2026-12-05","scheduledStart":"2026-12-05T18:00:00+01:00"}, self.now)
        self.assertEqual(result["status"], "ACTIVE_WINDOW")
        self.assertEqual(result["hoursToStart"], 5)
        self.assertFalse(result["enforced"])

    def test_invalid(self):
        self.assertEqual(observe_target({"raceDate":"2026-02-30"}, self.now)["status"], "INVALID_TARGET_DATE")
        self.assertEqual(observe_target({"raceDate":"2026-12-05","scheduledStart":"2026-12-05T18:00:00"}, self.now)["status"], "INVALID_START")

    def test_both_runners_missing_target(self):
        for runner in (market, stalltips):
            with patch.object(runner, "load_target", return_value=None), patch.object(runner, "discover_manifest_keys") as listing:
                result = runner.run_sync(store=object())
                self.assertEqual(result["state"], "NO_TARGET")
                self.assertEqual(result["calendarObservation"]["status"], "NO_STORED_TARGET")
                listing.assert_not_called()

    def test_past_target_does_not_block_archive_ingest(self):
        for runner in (market, stalltips):
            target = {"raceDate":"2020-01-01","raceDayKey":"TEST"}
            with patch.object(runner, "load_target", return_value=target), patch.object(runner, "discover_manifest_keys", return_value=[]) as listing:
                result = runner.run_sync(store=object())
                self.assertEqual(result["state"], "SYNC_COMPLETE")
                self.assertEqual(result["calendarObservation"]["status"], "PAST_TARGET_DATE")
                listing.assert_called_once()

    def test_production_start_time_schema(self):
        for runner, key in ((market, "state/upcoming.json"), (stalltips, "state/current-pre-race.json")):
            with self.subTest(runner=runner.__name__):
                store = Mock()
                store.get_bytes.return_value = json.dumps({"target": {
                    "raceDayKey": "TEST_2026-12-05", "raceDate": "2026-12-05",
                    "startTime": "2026-12-05T18:00:00+01:00",
                    "startTimeLocal": "2026-12-05T18:00:00",
                    "scheduledStart": "2026-12-05T19:00:00+01:00"
                }}).encode()
                target = runner.load_target(store=store, state_key=key)
                store.get_bytes.assert_called_once_with(key)
                self.assertEqual(target["scheduledStart"], "2026-12-05T18:00:00+01:00")
                result = observe_target(target, self.now)
                self.assertEqual(result["hoursToStart"], 5)
                self.assertFalse(result["enforced"])

    def test_legacy_start_time_schema(self):
        for runner in (market, stalltips):
            store = Mock()
            store.get_bytes.return_value = json.dumps({"target": {
                "raceDayKey": "TEST_2026-12-05", "raceDate": "2026-12-05",
                "scheduledStart": "2026-12-05T18:00:00+01:00"
            }}).encode()
            target = runner.load_target(store=store, state_key="state/test.json")
            self.assertEqual(observe_target(target, self.now)["hoursToStart"], 5)

if __name__ == "__main__":
    unittest.main()
