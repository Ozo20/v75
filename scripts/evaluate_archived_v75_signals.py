"""Compare fixed ranking signals at the same archived V75 row allocation."""

from __future__ import annotations

import argparse
from datetime import datetime, timedelta
from hashlib import sha256
import json
from math import isfinite
from pathlib import Path

from evaluate_v75_prize_tiers import evaluate_system
from settle_archived_v75 import OSLO, RIKSTOTO, aware_time, require
from v75.system_optimizer_v1 import softmax_probabilities


SIGNAL_WEIGHTS = {
    "market": {"market": 1.0},
    "coreMarket": {"core": 0.5, "market": 0.5},
    "stalltips": {"stalltips": 1.0},
    "coreMarketStalltips": {"core": 0.4, "market": 0.4, "stalltips": 0.2},
}


def local_time(value):
    timestamp = datetime.fromisoformat(value)
    return timestamp if timestamp.tzinfo is not None else timestamp.replace(tzinfo=OSLO)


def normalize(values):
    require(all(isfinite(value) and value >= 0 for value in values.values()), "Invalid signal")
    total = sum(values.values())
    require(total > 0, "Empty signal")
    return {start: value / total for start, value in values.items()}


def evaluate(directory, *, budget_nok=None):
    sources = {}

    def read(name, *, url=None):
        body = (directory / name).read_bytes()
        sources[name] = {"sha256": sha256(body).hexdigest()}
        data = json.loads(body)
        if url is None:
            return data
        sources[name]["url"] = RIKSTOTO + url
        require(data["success"] is True, f"Unsuccessful official response: {name}")
        return data["result"]

    archive = read("archive/archive-metadata.json")
    manifest = read("archive/run-manifest.json")
    meeting, = read("archive/discovery.json")["meetings"]
    pre_race_name = manifest["files"]["normalizedPreRace"]
    prediction_name = manifest["files"]["prediction"]
    ticket_name = manifest["files"]["ticket"]
    pre_race = read("archive/" + pre_race_name)
    prediction = read("archive/" + prediction_name)
    ticket = read("archive/" + ticket_name)
    point = ticket["selectedFrontierPoint"]
    if budget_nok is not None:
        matches = [point for point in ticket["budgetFrontier"] if point["budgetNok"] == budget_nok]
        require(len(matches) == 1, f"Expected one archived frontier point for {budget_nok} NOK")
        point, = matches
    require(point["actualCostNok"] == point["actualRows"] * ticket["rowPriceNok"]
            and 0 < point["actualCostNok"] <= point["budgetNok"], "Invalid archived coupon cost")
    race_day, pool_key = meeting["raceDayKey"], meeting["poolKey"]
    race_keys = meeting["raceKeys"]
    cutoff = aware_time(archive["run-manifest.json"]["lastModified"])
    prefix = archive["run-manifest.json"]["key"].removesuffix("run-manifest.json")
    require(meeting["singleTrack"] is True and len(set(race_keys)) == 7
            and all(item["raceDayKey"] == race_day for item in (manifest, prediction, ticket, pre_race))
            and pre_race["pool"]["poolKey"] == pool_key
            and manifest["guardrails"]["resultsFetched"] is False
            and ticket["guardrails"]["outcomesUsed"] is False
            and prediction["guardrails"]["outcomesAvailableToModel"] is False,
            "Core archive is not an identified before-race V75 run")
    for name in ("run-manifest.json", "discovery.json", pre_race_name, prediction_name, ticket_name):
        item = archive[name]
        require(item["key"] == prefix + name and aware_time(item["lastModified"]) <= cutoff,
                f"Core artifact is from a different or late run: {name}")
        sources["archive/" + name].update(item)

    market = read("market.json")
    first_start = aware_time(market["target"]["startTime"])
    require(market["target"]["poolKey"] == pool_key and market["target"]["raceKeys"] == race_keys
            and market["sources"]["market"]["available"] is True
            and market["guardrails"]["outcomesUsed"] is False
            and aware_time(manifest["createdAt"]) <= cutoff < first_start, "Market or cutoff mismatch")

    def check_capture(name, expected_key, capture, max_age):
        item = read(name + ".metadata.json")
        modified = aware_time(item["lastModified"])
        require(item["key"].startswith(expected_key) and capture <= modified <= cutoff
                and cutoff - capture <= timedelta(minutes=max_age), f"Invalid timing for {name}")
        sources[name].update(item)

    market_capture = aware_time(market["capturedAt"])
    check_capture("market.json", f"pre-race/{meeting['date']}/{race_day}/", market_capture, 10)
    stalltips = None
    if (directory / "stalltips.json").exists():
        stalltips = read("stalltips.json")
        require(stalltips["raceDayKey"] == race_day and stalltips["product"] == "V75"
                and aware_time(stalltips["startTime"]) == first_start and stalltips["sampleCount"] >= 15
                and stalltips["guardrails"]["outcomesUsed"] is False, "Unusable Stalltips capture")
        check_capture("stalltips.json", f"stalltips/{meeting['date']}/{race_day}/",
                      aware_time(stalltips["lastCapturedAt"]), 25)
        require([leg["legNumber"] for leg in stalltips["legs"]] == list(range(1, 8)),
                "Stalltips legs are incomplete")

    base = f"/api/results/raceDays/{race_day}"
    official = read("official/race-results.json", url=f"{base}/raceresults")
    status = read("official/payout-status.json", url=f"/api/racedays/{race_day}/payoutStatus")
    scratches = read("official/scratched.json", url=f"{base}/scratchedStarts")
    require(official["raceDay"] == race_day and status["raceDayWasAbandoned"] is False
            and pool_key in status["poolKeysOpenedForPay"]
            and set(meeting["raceNumbers"]) <= set(status["racesOpenedForPay"]),
            "Official pool results are unavailable")
    require([leg["leg"] for leg in point["legs"]] == list(range(1, 8))
            and [leg["leg"] for leg in prediction["legs"]] == list(range(1, 8))
            and [leg["leg"] for leg in pre_race["legs"]] == list(range(1, 8))
            and [leg["legNumber"] for leg in market["legs"]] == list(range(1, 8)),
            "The comparison requires seven aligned legs")

    variants = {"core": []}
    variants.update({name: [] for name, weights in SIGNAL_WEIGHTS.items()
                     if stalltips is not None or "stalltips" not in weights})
    outcomes = {}
    scratched_selections = {name: [] for name in variants}
    for core_leg, pre_leg, market_leg, selection, number, race_key in zip(
            prediction["legs"], pre_race["legs"], market["legs"], point["legs"],
            meeting["raceNumbers"], race_keys, strict=True):
        leg = selection["leg"]
        require(core_leg["raceKey"] == pre_leg["raceKey"] == market_leg["raceKey"] == race_key
                and core_leg["raceNumber"] == pre_leg["raceNumber"] == market_leg["raceNumber"] == number,
                f"Race identity mismatch in leg {leg}")
        require(local_time(market_leg["marketUpdatedTime"]) <= market_capture,
                f"Market update follows capture in leg {leg}")
        race = read(f"official/race-{number}.json", url=f"{base}/{number}/completeresults")
        require(race["isComplete"] is True and cutoff < local_time(race["startTime"]),
                f"Official result incomplete or start at/before cutoff in leg {leg}")
        winners = [entry for entry in race["results"] if entry["place"] == 1]
        require(len(winners) == 1, f"Dead heat or no winner in leg {leg}")
        winner = winners[0]
        winning_start = winner["startNumber"]
        aggregate = official["raceWinners"][str(number)]
        require([entry["startNumber"] for entry in aggregate if entry["place"] == 1] == [winning_start],
                f"Official winners disagree in leg {leg}")

        horses = {horse["startNumber"]: horse for horse in market_leg["horses"]
                  if horse["eligible"] is True and horse["scratched"] is False}
        core_identities = {entry["startNumber"]: entry["horse"]["registrationNumber"]
                           for entry in pre_leg["entries"] if entry["start"]["eligibleForPrediction"] is True}
        require(core_identities == {start: horse["horseRegistrationNumber"] for start, horse in horses.items()}
                and all(core_identities.values()), f"Core and market horse identities differ in leg {leg}")
        rankings = core_leg["rankings"]
        scores = [row["score"] for row in rankings]
        require(all(isfinite(score) for score in scores), f"Invalid Core score in leg {leg}")
        ranked = [row["startNumber"] for row in rankings]
        require(len(ranked) == len(set(ranked)) and set(ranked) == horses.keys()
                and winning_start in horses
                and horses[winning_start]["horseRegistrationNumber"] == winner["horseRegistrationNumber"],
                f"Core, market or official winner do not align in leg {leg}")
        signals = {
            "core": dict(zip(ranked, softmax_probabilities(scores), strict=True)),
            "market": normalize({start: horse["market"]["percentage"] for start, horse in horses.items()}),
        }
        if stalltips is not None:
            observed = {horse["startNumber"]: horse["selectionFrequency"]
                        for horse in stalltips["legs"][leg - 1]["horses"]}
            signals["stalltips"] = normalize({start: observed.get(start, 0) for start in horses})
        outcomes[leg] = {"winnerStartNumber": winning_start}
        variants["core"].append(selection)
        k = selection["k"]
        require(len(set(selection["selectedStartNumbers"])) == k
                and set(selection["selectedStartNumbers"]) <= horses.keys(),
                f"Invalid archived selections in leg {leg}")
        for name, weights in SIGNAL_WEIGHTS.items():
            if name not in variants:
                continue
            scores = {start: sum(weight * signals[signal][start] for signal, weight in weights.items())
                      for start in horses}
            starts = sorted(scores, key=lambda start: (-scores[start], start))[:k]
            variants[name].append({"leg": leg, "k": k, "selectedStartNumbers": starts})
        for name, selections in variants.items():
            scratched = set(selections[-1]["selectedStartNumbers"]) & set(scratches.get(str(number), []))
            if scratched:
                scratched_selections[name].append({"leg": leg, "startNumbers": sorted(scratched)})

    comparisons = {}
    for name, legs in variants.items():
        result = evaluate_system({"actualRows": point["actualRows"], "legs": legs}, outcomes)
        comparisons[name] = {
            "weights": SIGNAL_WEIGHTS.get(name, {"core": 1.0}),
            "coveredWinningLegs": result["maxCorrect"],
            "correctRowDistribution": result["correctRowDistribution"] if not scratched_selections[name] else None,
            "selectedScratches": scratched_selections[name],
            "legs": [{**record, "selectedStartNumbers": selection["selectedStartNumbers"]}
                     for record, selection in zip(result["legs"], legs, strict=True)],
        }
    return {
        "raceDayKey": race_day,
        "raceDayName": ticket["raceDayName"],
        "poolKey": pool_key,
        "cutoff": cutoff.isoformat(),
        "scheduledFirstStart": first_start.isoformat(),
        "rows": point["actualRows"],
        "costNok": point["actualCostNok"],
        "stalltipsAvailable": stalltips is not None,
        "comparisons": comparisons,
        "sources": sources,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("meetings", nargs="+", type=Path)
    args = parser.parse_args()
    try:
        results = [evaluate(path) for path in args.meetings]
    except (ValueError, KeyError, TypeError, OSError, ArithmeticError, AssertionError) as exc:
        parser.exit(2, f"Cannot compare archived V75 signals: {exc}\n")
    print(json.dumps({
        "method": "Retrospective fixed weights; same archived Core row allocation per meeting",
        "scoresAreCalibratedProbabilities": False,
        "meetings": results,
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
