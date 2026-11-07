from __future__ import annotations

from copy import deepcopy
from decimal import Decimal
from itertools import product
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from settle_archived_v75 import settle


class SettlementTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.archive = self.root / "archive"
        self.official = self.root / "official"
        self.race_day = "BJ_NR_2026-01-10"
        self.date = "2026-01-10"
        self.pool = f"{self.race_day}#V75#1"
        common = {"raceDayKey": self.race_day, "raceDate": self.date}
        identities = [
            {"leg": number, "raceNumber": number, "raceKey": f"{self.race_day}#{number}"}
            for number in range(1, 8)
        ]
        files = {
            "prediction": "candidate-v2a-speed-predictions.json",
            "ticket": "live-ticket.json",
            "normalizedPreRace": "normalized/pre-race.json",
            "discovery": "discovery.json",
        }
        policy = {"defaultPolicy": "MAX_P7", "selectedBudgetNok": 100, "rowPriceNok": 0.5}
        rankings = [{"startNumber": start, "rank": start, "score": 0} for start in (1, 2)]
        entries = [
            {"startNumber": start, "horse": {"registrationNumber": f"horse-{start}"}}
            for start in (1, 2)
        ]
        self.write(self.archive, "run-manifest.json", {
            **common, **policy, "pipeline": "live-v75-v1", "createdAt": self.date + "T16:30:00+00:00",
            "guardrails": {"preRaceOnly": True, "resultsFetched": False, "outcomesGenerated": False},
            "files": files,
        })
        raw_manifest = f"raw/{self.date}/manifest.json"
        self.write(self.archive, raw_manifest, {
            **common, "mode": "pre-race",
            "guardrails": {"resultsFetched": False, "allHistoryStrictlyBeforeRaceDate": True},
        })
        self.metadata = {
            name: {"key": f"core/{self.date}/run/{name}", "lastModified": self.date + "T16:31:00+00:00"}
            for name in ("run-manifest.json", raw_manifest, *files.values())
        }
        self.write(self.archive, "archive-metadata.json", self.metadata)
        self.write(self.archive, files["discovery"], {"meetings": [{
            "raceDayKey": self.race_day, "date": self.date, "poolKey": self.pool, "singleTrack": True,
            "isMultiTrack": False, "raceNumbers": list(range(1, 8)),
            "raceKeys": [identity["raceKey"] for identity in identities],
        }]})
        self.write(self.archive, files["normalizedPreRace"], {
            **common, "pool": {"poolKey": self.pool, "product": "V75", "isMultiTrack": False},
            "legs": [{**identity, "entries": entries} for identity in identities],
        })
        self.write(self.archive, files["prediction"], {
            **common, "model": "candidate-v2a-speed", "guardrails": {"outcomesAvailableToModel": False},
            "legs": [{**identity, "rankings": rankings} for identity in identities],
        })
        self.write(self.archive, files["ticket"], {
            **common, **policy, "horseModel": "candidate-v2a-speed", "guardrails": {"outcomesUsed": False},
            "selectedFrontierPoint": {
                "budgetNok": 100, "rowPriceNok": 0.5, "actualRows": 128, "actualCostNok": 64,
                "legs": [{"leg": number, "k": 2, "selectedStartNumbers": [1, 2], "probabilityMass": 1}
                         for number in range(1, 8)],
            },
        })
        self.result("payout-status.json", {"raceDayWasAbandoned": False,
                    "poolKeysOpenedForPay": [self.pool], "racesOpenedForPay": list(range(1, 8))})
        self.result("payouts.json", [
            {"numberOfCorrectSelections": correct, "amount": amount, "isJoker": False,
             "isJackpot": False, "isMovedUp": False}
            for correct, amount in ((5, 0.1), (6, 2.10), (7, 100))
        ])
        self.result("scratched.json", {})
        self.result("race-results.json", {"raceDay": self.race_day, "raceWinners": {
            str(number): [{"startNumber": 1, "place": 1}] for number in range(1, 8)
        }})
        self.race = {"startTime": self.date + "T19:00:00", "isComplete": True,
                     "results": [{"place": 1, "startNumber": 1, "horseRegistrationNumber": "horse-1"}]}
        for number in range(1, 8):
            self.result(f"race-{number}.json", self.race)

    def write(self, root, name, payload):
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload), encoding="utf-8")

    def result(self, name, payload):
        self.write(self.official, name, {"success": True, "result": payload})

    def test_counts_rows_and_multiplies_official_payout_per_tier(self):
        report = settle(self.archive, self.official)
        counts = {str(correct): 0 for correct in range(8)}
        for row in product((1, 2), repeat=7):
            counts[str(row.count(1))] += 1
        self.assertEqual(report["evaluation"]["correctRowDistribution"], counts)
        self.assertEqual(Decimal(report["grossPayoutNok"]), Decimal("116.80"))
        self.assertEqual(Decimal(report["netPayoutNok"]), Decimal("52.80"))

    def test_rejects_archive_at_start(self):
        self.metadata["live-ticket.json"]["lastModified"] = self.date + "T18:00:00+00:00"
        self.write(self.archive, "archive-metadata.json", self.metadata)
        with self.assertRaisesRegex(ValueError, "late archive metadata"):
            settle(self.archive, self.official)

    def test_rejects_reserve_case(self):
        self.result("scratched.json", {"1": [2]})
        with self.assertRaisesRegex(ValueError, "reserve rules"):
            settle(self.archive, self.official)

    def test_rejects_mismatched_winner_identity(self):
        race = deepcopy(self.race)
        race["results"][0]["horseRegistrationNumber"] = "horse-2"
        self.result("race-1.json", race)
        with self.assertRaisesRegex(ValueError, "Winner registration mismatch"):
            settle(self.archive, self.official)


if __name__ == "__main__":
    unittest.main()
