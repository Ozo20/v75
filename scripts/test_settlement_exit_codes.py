import io
import json
import sys
import unittest
from contextlib import redirect_stdout
from tempfile import TemporaryDirectory
from unittest.mock import patch

import run_v75_settlement as job


class SettlementExitCodeTest(unittest.TestCase):

    def run_job(self, outcome, expected_code, expected_status):
        with TemporaryDirectory() as directory:
            argv = [
                "run_v75_settlement.py",
                "--date", "2026-10-24",
                "--fixtures", directory,
                "--fixture-payouts", directory,
                "--output", directory,
            ]

            output = io.StringIO()

            with patch.object(sys, "argv", argv):
                with patch.object(job, "settle_date") as settle:
                    if isinstance(outcome, Exception):
                        settle.side_effect = outcome
                    else:
                        settle.return_value = outcome

                    with redirect_stdout(output):
                        code = job.main()

            self.assertEqual(code, expected_code)

            result = json.loads(output.getvalue())
            self.assertEqual(result["status"], expected_status)
            self.assertEqual(result["date"], "2026-10-24")

    def test_created(self):
        self.run_job(
            {"status": "CREATED"}, 0, "CREATED"
        )

    def test_unchanged(self):
        self.run_job(
            {"status": "UNCHANGED"}, 0, "UNCHANGED"
        )

    def test_pending(self):
        self.run_job(
            job.Pending("Missing market capture"),
            0, "PENDING"
        )

    def test_published_report_conflict(self):
        self.run_job(
            job.PublishedReportConflict("Immutable conflict"),
            0, "REVIEW_REQUIRED"
        )

    def test_storage_error(self):
        self.run_job(
            OSError("Storage unavailable"),
            1, "RETRY"
        )

    def test_invalid_evaluation(self):
        self.run_job(
            ValueError("Invalid evaluation"),
            1, "REVIEW_REQUIRED"
        )

    def test_missing_required_data(self):
        self.run_job(
            KeyError("Required field"),
            1, "REVIEW_REQUIRED"
        )

    def test_unexpected_type_error(self):
        self.run_job(
            TypeError("Invalid type"),
            1, "REVIEW_REQUIRED"
        )


if __name__ == "__main__":
    unittest.main()
