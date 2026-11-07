"""Settle one archived standard V75 coupon against saved Rikstoto responses."""

from __future__ import annotations

import argparse
from datetime import datetime
from decimal import Decimal
from hashlib import sha256
import json
from math import isclose, isfinite
from pathlib import Path
from zoneinfo import ZoneInfo

from evaluate_v75_prize_tiers import evaluate_system
from v75.system_optimizer_v1 import BETA, softmax_probabilities


OSLO = ZoneInfo("Europe/Oslo")
RIKSTOTO = "https://www.rikstoto.no"
TIERS = (5, 6, 7)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def aware_time(value):
    timestamp = datetime.fromisoformat(value)
    require(timestamp.utcoffset() is not None, "Archive timestamp has no timezone")
    return timestamp


def settle(archive: Path, official: Path) -> dict:
    sources = {}

    def load(root, name, url=None):
        body = (root / name).read_bytes()
        digest = sha256(body).hexdigest()
        data = json.loads(body, parse_float=Decimal)
        if url is not None:
            sources["rikstoto/" + name] = {"url": RIKSTOTO + url, "sha256": digest}
            require(data.get("success") is True, f"Rikstoto response failed: {name}")
            return data["result"]
        sources["archive/" + name] = {"sha256": digest}
        return data

    metadata = load(archive, "archive-metadata.json")
    manifest = load(archive, "run-manifest.json")
    race_day = manifest["raceDayKey"]
    race_date = manifest["raceDate"]
    raw_manifest_name = f"raw/{race_date}/manifest.json"
    discovery = load(archive, "discovery.json")
    pre_race = load(archive, "normalized/pre-race.json")
    prediction = load(archive, "candidate-v2a-speed-predictions.json")
    ticket = load(archive, "live-ticket.json")
    raw_manifest = load(archive, raw_manifest_name)
    expected_files = {
        "discovery": "discovery.json",
        "normalizedPreRace": "normalized/pre-race.json",
        "prediction": "candidate-v2a-speed-predictions.json",
        "ticket": "live-ticket.json",
    }
    require(all(manifest["files"].get(key) == name for key, name in expected_files.items()),
            "Run manifest does not identify the expected input files")

    require(manifest["pipeline"] == "live-v75-v1", "Unsupported archive pipeline")
    for document in (raw_manifest, pre_race, prediction, ticket):
        require(document["raceDayKey"] == race_day and document["raceDate"] == race_date,
                "Archive contains different race days")
    require(manifest["guardrails"]["preRaceOnly"] is True
            and manifest["guardrails"]["resultsFetched"] is False
            and manifest["guardrails"]["outcomesGenerated"] is False
            and raw_manifest["mode"] == "pre-race"
            and raw_manifest["guardrails"]["resultsFetched"] is False
            and raw_manifest["guardrails"]["allHistoryStrictlyBeforeRaceDate"] is True
            and prediction["guardrails"]["outcomesAvailableToModel"] is False
            and ticket["guardrails"]["outcomesUsed"] is False, "Before-race provenance is missing")
    require(prediction["model"] == ticket["horseModel"] == "candidate-v2a-speed",
            "Unsupported prediction model")
    require(ticket["defaultPolicy"] == manifest["defaultPolicy"] == "MAX_P7",
            "Unsupported ticket policy")
    require(len(discovery["meetings"]) == 1, "Expected one archived meeting")
    meeting = discovery["meetings"][0]
    pool_key = meeting["poolKey"]
    numbers = meeting["raceNumbers"]
    require(meeting["raceDayKey"] == race_day and meeting["date"] == race_date
            and meeting["singleTrack"] is True and meeting["isMultiTrack"] is False
            and pre_race["pool"]["isMultiTrack"] is False
            and pre_race["pool"]["product"] == "V75"
            and len(numbers) == len(set(numbers)) == 7
            and pre_race["pool"]["poolKey"] == pool_key == f"{race_day}#V75#{numbers[0]}"
            and meeting["raceKeys"] == [f"{race_day}#{number}" for number in numbers],
            "Expected a single-track V75 pool with seven identified races")

    payout_status = load(official, "payout-status.json", f"/api/racedays/{race_day}/payoutStatus")
    require(payout_status["raceDayWasAbandoned"] is False
            and pool_key in payout_status["poolKeysOpenedForPay"]
            and set(numbers) <= set(payout_status["racesOpenedForPay"]),
            "The official pool or a race is unavailable for payment")
    results = load(official, "race-results.json", f"/api/results/racedays/{race_day}/raceresults")
    require(results["raceDay"] == race_day, "Official results have a different race day")
    result_base = f"/api/results/raceDays/{race_day}"
    scratches = load(official, "scratched.json", f"{result_base}/scratchedStarts")
    official_races = {
        number: load(official, f"race-{number}.json", f"{result_base}/{number}/completeresults")
        for number in numbers
    }
    require(all(race["isComplete"] is True for race in official_races.values()),
            "At least one official result is incomplete")
    first_start = datetime.fromisoformat(official_races[numbers[0]]["startTime"])
    if first_start.tzinfo is None:
        first_start = first_start.replace(tzinfo=OSLO)
    require(first_start.astimezone(OSLO).date().isoformat() == race_date,
            "Official first race starts on a different date")
    require(aware_time(manifest["createdAt"]) < first_start,
            "Run manifest was created at or after the first race")
    run_prefix = metadata["run-manifest.json"]["key"].removesuffix("run-manifest.json")
    require(run_prefix.startswith(f"core/{race_date}/"), "Unexpected Core archive prefix")
    for name in (raw_manifest_name, "run-manifest.json", *expected_files.values()):
        item = metadata[name]
        require(item["key"] == run_prefix + name and aware_time(item["lastModified"]) < first_start,
                f"Object has inconsistent or late archive metadata: {name}")
        sources["archive/" + name].update(item)

    payout_rows = load(official, "payouts.json",
                       f"/api/game/prizepayout/{race_day}/V75?raceNumber={numbers[0]}")
    require(sorted(row["numberOfCorrectSelections"] for row in payout_rows) == list(TIERS),
            "Expected exactly one official amount for each of the three tiers")
    require(all(row["amount"] >= 0 and all(row[flag] is False
                for flag in ("isJoker", "isJackpot", "isMovedUp")) for row in payout_rows),
            "Special payout rules require manual reconciliation")
    amounts = {row["numberOfCorrectSelections"]: Decimal(row["amount"]) for row in payout_rows}
    system = ticket["selectedFrontierPoint"]
    require(system["budgetNok"] == ticket["selectedBudgetNok"] == manifest["selectedBudgetNok"],
            "Archive budget does not match the selected coupon")
    require(system["rowPriceNok"] == ticket["rowPriceNok"] == manifest["rowPriceNok"]
            and system["actualCostNok"] == system["actualRows"] * system["rowPriceNok"]
            and 0 < system["actualCostNok"] <= system["budgetNok"], "Inconsistent coupon cost")
    require(all([leg["leg"] for leg in legs] == list(range(1, 8))
                for legs in (pre_race["legs"], prediction["legs"], system["legs"])),
            "Expected exactly seven ordered legs in the archive")

    by_leg = {}
    for number, race_key, pre_leg, predicted_leg, coupon_leg in zip(
            numbers, meeting["raceKeys"], pre_race["legs"], prediction["legs"], system["legs"], strict=True):
        leg = coupon_leg["leg"]
        require(all(record["raceKey"] == race_key and record["raceNumber"] == number
                    for record in (pre_leg, predicted_leg)), f"Race identity mismatch in leg {leg}")
        winners = [entry for entry in official_races[number]["results"] if entry["place"] == 1]
        aggregate = [entry["startNumber"] for entry in results["raceWinners"][str(number)]
                     if entry["place"] == 1]
        require(len(winners) == 1 and aggregate == [winners[0]["startNumber"]],
                f"Dead heat or conflicting official winners in leg {leg}")
        winner = winners[0]
        start_number = winner["startNumber"]
        entries = {entry["startNumber"]: entry for entry in pre_leg["entries"]}
        require(len(entries) == len(pre_leg["entries"]), f"Duplicate starts in leg {leg}")
        registration = entries[start_number]["horse"]["registrationNumber"]
        require(bool(registration) and registration == winner["horseRegistrationNumber"],
                f"Winner registration mismatch in leg {leg}")
        rankings = predicted_leg["rankings"]
        ranked = {row["startNumber"]: row for row in rankings}
        selected = coupon_leg["selectedStartNumbers"]
        require(sorted(row["rank"] for row in rankings) == list(range(1, len(rankings) + 1)),
                f"Invalid model ranks in leg {leg}")
        require(len(ranked) == len(rankings) and len(selected) == len(set(selected)) == coupon_leg["k"]
                and bool(selected) and start_number in ranked and set(selected) <= ranked.keys(),
                f"Invalid prediction or coupon selections in leg {leg}")
        require(not set(selected).intersection(scratches.get(str(number), [])),
                f"A selected horse was scratched in leg {leg}; reserve rules require manual reconciliation")
        scores = [float(row["score"]) for row in rankings]
        require(all(isfinite(score) for score in scores), f"Invalid model score in leg {leg}")
        probabilities = dict(zip(ranked, softmax_probabilities(scores), strict=True))
        require(isclose(sum(probabilities[start] for start in selected),
                        float(coupon_leg["probabilityMass"]), abs_tol=1e-12),
                f"Archived coverage does not match the prediction in leg {leg}")
        by_leg[leg] = {
            "raceKey": race_key,
            "winnerStartNumber": start_number,
            "winnerRegistrationNumber": registration,
            "winnerModelRank": ranked[start_number]["rank"],
            "winnerModelProbability": probabilities[start_number],
        }

    evaluation = evaluate_system(system, by_leg)
    for leg in evaluation["legs"]:
        leg.update(by_leg[leg["leg"]])
    tiers = {}
    gross = Decimal(0)
    for correct, amount in amounts.items():
        rows = evaluation["correctRowDistribution"][str(correct)]
        payout = rows * amount
        gross += payout
        tiers[str(correct)] = {"rows": rows, "officialNokPerRow": str(amount), "payoutNok": str(payout)}
    cost = Decimal(system["actualCostNok"])

    return {
        "schemaVersion": "1.0",
        "raceDayKey": race_day,
        "poolKey": pool_key,
        "runPrefix": run_prefix,
        "archivedAt": metadata["run-manifest.json"]["lastModified"],
        "officialFirstRaceTime": first_start.isoformat(),
        "model": prediction["model"],
        "provisionalSoftmaxBeta": BETA,
        "policy": ticket["defaultPolicy"],
        "couponRows": system["actualRows"],
        "couponCostNok": str(cost),
        "evaluation": evaluation,
        "tiers": tiers,
        "grossPayoutNok": str(gross),
        "netPayoutNok": str(gross - cost),
        "settlementBasis": "Archived suggested coupon; no purchase assumed",
        "sources": sources,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--official", type=Path, required=True)
    args = parser.parse_args()
    try:
        report = settle(args.archive, args.official)
    except (ValueError, KeyError, TypeError, OSError, ArithmeticError, AssertionError) as exc:
        parser.exit(2, f"Cannot settle archived V75 coupon: {exc}\n")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
