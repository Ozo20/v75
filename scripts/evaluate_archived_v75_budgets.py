"""Replay archived V75 budget points with official payouts per prize row."""

from __future__ import annotations

import argparse
from collections import defaultdict
from decimal import Decimal
from hashlib import sha256
import json
from pathlib import Path

from evaluate_archived_v75_signals import evaluate
from settle_archived_v75 import RIKSTOTO, TIERS, require


def replay(root, payouts, budgets):
    totals = defaultdict(list)
    for directory in sorted(path for path in root.iterdir() if path.is_dir()):
        official = payouts / f"{directory.name}.json"
        body = official.read_bytes()
        response = json.loads(body, parse_float=Decimal)
        require(response["success"] is True, f"Missing official payout for {directory.name}")
        rows = response["result"]
        require(sorted(row["numberOfCorrectSelections"] for row in rows) == list(TIERS),
                f"Incomplete payout tiers for {directory.name}")
        amounts = {}
        for row in rows:
            amount = Decimal(row["amount"])
            require(amount.is_finite() and amount >= 0, f"Invalid payout for {directory.name}")
            require(amount == 0 or not (row["isJoker"] or row["isJackpot"] or row["isMovedUp"]),
                    f"Special payout requires manual review for {directory.name}")
            amounts[str(row["numberOfCorrectSelections"])] = amount

        for budget in budgets:
            result = evaluate(directory, budget_nok=budget)
            race_day = result["raceDayKey"]
            first_race = result["poolKey"].rsplit("#", 1)[-1]
            cost = Decimal(str(result["costNok"]))
            for variant, comparison in result["comparisons"].items():
                counts = comparison["correctRowDistribution"]
                detail = {
                    "raceDayKey": race_day,
                    "rows": result["rows"],
                    "costNok": str(cost),
                    "coveredWinningLegs": comparison["coveredWinningLegs"],
                    "selectedScratches": comparison["selectedScratches"],
                    "officialPayoutNokPerRow": {tier: str(amount) for tier, amount in amounts.items()},
                    "payoutSha256": sha256(body).hexdigest(),
                    "payoutUrl": f"{RIKSTOTO}/api/game/prizepayout/{race_day}/V75?raceNumber={first_race}",
                }
                if counts is not None:
                    paid = sum(amount * counts[tier] for tier, amount in amounts.items())
                    detail.update(grossNok=str(paid), netNok=str(paid - cost),
                                  rowsPerPrizeTier={tier: counts[tier] for tier in amounts})
                totals[budget, variant].append(detail)

    report = []
    for (budget, variant), meetings in sorted(totals.items()):
        settled = [meeting for meeting in meetings if "grossNok" in meeting]
        spent = sum(Decimal(meeting["costNok"]) for meeting in settled)
        gross = sum(Decimal(meeting["grossNok"]) for meeting in settled)
        report.append({
            "budgetNok": budget,
            "variant": variant,
            "settledMeetings": len(settled),
            "totalCostNok": str(spent),
            "totalGrossNok": str(gross),
            "totalNetNok": str(gross - spent),
            "meetingsWithPayout": sum(Decimal(meeting["grossNok"]) > 0 for meeting in settled),
            "meetings": meetings,
        })
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--meetings", type=Path, required=True)
    parser.add_argument("--payouts", type=Path, required=True)
    parser.add_argument("--budgets", type=int, nargs="+", required=True)
    args = parser.parse_args()
    try:
        results = replay(args.meetings, args.payouts, sorted(set(args.budgets)))
    except (ValueError, KeyError, TypeError, OSError, ArithmeticError, AssertionError) as exc:
        parser.exit(2, f"Cannot replay archived V75 budgets: {exc}\n")
    print(json.dumps({
        "method": "Hypothetical historical coupons at published payout rates; no estimate of future returns",
        "results": results,
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
