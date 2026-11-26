"""Build one immutable post-race budget report per archived V75 pool."""

from __future__ import annotations

import argparse
from datetime import UTC, date, datetime, timedelta
from hashlib import sha256
import json
from pathlib import Path
import re
import shutil
from tempfile import NamedTemporaryFile, TemporaryDirectory
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from botocore.exceptions import BotoCoreError, ClientError

from evaluate_archived_v75_budgets import replay
from hest_data_foundation import LocalImmutableObjectStore
from queue_v75_notification_s3 import Boto3ObjectStore
from settle_archived_v75 import OSLO, RIKSTOTO, TIERS, aware_time, require


BUDGETS = (100, 200, 300, 400, 500, 600, 800, 1000)
REPORT_PREFIX = "settlements/v1"
RACE_DAY_PATTERN = re.compile(r"[A-Za-z0-9_-]+")
ARCHIVE_FILES = ("discovery.json", "normalized/pre-race.json",
                 "candidate-v2a-speed-predictions.json", "live-ticket.json")


class Pending(Exception):
    """The required input is still unavailable."""


class PublishedReportConflict(ValueError):
    """An immutable published report differs from replay."""


class AtomicLocalStore(LocalImmutableObjectStore):
    def put_if_absent(self, key, body, *, content_type):
        path = self.path_for(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=path.parent, delete_on_close=False) as temp:
            temp.write(body)
            temp.close()
            try:
                path.hardlink_to(temp.name)
            except FileExistsError:
                return False
        return True


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def prefixes(store, prefix):
    pages = store.client.get_paginator("list_objects_v2").paginate(
        Bucket=store.bucket, Prefix=prefix, Delimiter="/",
    )
    return sorted(item["Prefix"] for page in pages for item in page.get("CommonPrefixes", []))


def archive_object(store, key):
    try:
        response = store.client.get_object(Bucket=store.bucket, Key=key)
    except store.client.exceptions.NoSuchKey as exc:
        raise Pending(f"Archive object not available: {key}") from exc
    with response["Body"] as body:
        return body.read(), {"key": key, "lastModified": response["LastModified"].isoformat()}


def available_capture(store, prefix, filename, cutoff, capture_field, max_age):
    for run in reversed(prefixes(store, prefix)):
        stamp = run.rstrip("/").rsplit("/", 1)[-1]
        captured_second = datetime.strptime(stamp, "%Y%m%dT%H%M%SZ").replace(tzinfo=UTC)
        if captured_second > cutoff:
            continue
        if cutoff - captured_second >= timedelta(minutes=max_age, seconds=1):
            break
        try:
            body, metadata = archive_object(store, run + filename)
        except Pending:
            continue
        stored_at = aware_time(metadata["lastModified"])
        if stored_at > cutoff:
            continue
        capture = aware_time(json.loads(body)[capture_field])
        if capture <= stored_at and cutoff - capture <= timedelta(minutes=max_age):
            return body, metadata
    return None


def meeting_identity(directory):
    meeting, = json.loads((directory / "archive/discovery.json").read_bytes())["meetings"]
    race_day = meeting["raceDayKey"]
    numbers = meeting["raceNumbers"]
    require(bool(RACE_DAY_PATTERN.fullmatch(race_day)) and len(set(numbers)) == 7
            and all(type(number) is int and number > 0 for number in numbers)
            and meeting["poolKey"] == f"{race_day}#V75#{numbers[0]}",
            "Unexpected V75 pool identity")
    return meeting


def stage_archive(store, meeting_date, directory):
    archive = directory / "archive"
    archive.mkdir(parents=True)
    runs = prefixes(store, f"core/{meeting_date}/")
    if not runs:
        raise Pending("No Core archive for date")
    # The last published run is the decision being replayed. An upload without
    # a manifest is still in progress and is retried on the next invocation.
    prefix = runs[-1]
    files = ("run-manifest.json", *ARCHIVE_FILES)
    metadata = {}
    for name in files:
        body, metadata[name] = archive_object(store, prefix + name)
        path = archive / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body)
    write_json(archive / "archive-metadata.json", metadata)
    cutoff = aware_time(metadata["run-manifest.json"]["lastModified"])
    meeting = meeting_identity(directory)
    race_day = meeting["raceDayKey"]
    require(meeting["date"] == meeting_date, "Archive date differs from the discovered meeting")
    market = available_capture(store, f"pre-race/{meeting_date}/{race_day}/", "snapshot.json",
                               cutoff, "capturedAt", 10)
    if market is None:
        raise Pending("No fresh market capture at the Core decision cutoff")
    stalltips = available_capture(store, f"stalltips/{meeting_date}/{race_day}/", "consensus.json",
                                  cutoff, "lastCapturedAt", 25)
    if stalltips is not None:
        sample = json.loads(stalltips[0])
        if sample.get("sampleCount", 0) < 15 or sample.get("raceDayKey") != race_day:
            stalltips = None
    for name, capture in (("market.json", market), ("stalltips.json", stalltips)):
        if capture is not None:
            body, item = capture
            (directory / name).write_bytes(body)
            write_json(directory / (name + ".metadata.json"), item)


def official_response(path):
    url = RIKSTOTO + path
    request = Request(url, headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"})
    try:
        with urlopen(request, timeout=15) as response:
            body = response.read()
    except HTTPError as exc:
        if exc.code == 404:
            raise Pending(f"Rikstoto endpoint not ready: {path}") from exc
        raise
    document = json.loads(body)
    if document.get("success") is not True:
        raise Pending(f"Rikstoto response not ready: {path}")
    return body, document["result"]


def check_payout_status(status, meeting):
    if status["raceDayWasAbandoned"]:
        raise ValueError("Official meeting was abandoned; manual review required")
    if (meeting["poolKey"] not in status["poolKeysOpenedForPay"]
            or not set(meeting["raceNumbers"]) <= set(status["racesOpenedForPay"])):
        raise Pending("Rikstoto has not opened all seven races and the V75 pool for payment")


def stage_official(directory, payout_path, meeting, now):
    market = json.loads((directory / "market.json").read_bytes())
    if now <= aware_time(market["target"]["startTime"]):
        raise Pending("The first V75 leg has not started")
    race_day = meeting["raceDayKey"]
    numbers = meeting["raceNumbers"]
    base = f"/api/results/raceDays/{race_day}"
    official = directory / "official"
    official.mkdir()
    body, status = official_response(f"/api/racedays/{race_day}/payoutStatus")
    check_payout_status(status, meeting)
    (official / "payout-status.json").write_bytes(body)
    paths = {"race-results": f"{base}/raceresults", "scratched": f"{base}/scratchedStarts"}
    paths.update({f"race-{number}": f"{base}/{number}/completeresults" for number in numbers})
    for name, path in paths.items():
        body, result = official_response(path)
        if name.startswith("race-") and name != "race-results" and result["isComplete"] is not True:
            raise Pending(f"Official result is incomplete: {name}")
        (official / f"{name}.json").write_bytes(body)
    body, amounts = official_response(f"/api/game/prizepayout/{race_day}/V75?raceNumber={numbers[0]}")
    observed_tiers = [row["numberOfCorrectSelections"] for row in amounts]
    if set(observed_tiers) < set(TIERS):
        raise Pending("Rikstoto has not published all V75 payout tiers")
    payout_path.write_bytes(body)


def settle_date(meeting_date, *, archive_store, fixtures, fixture_payouts, sink, now):
    with TemporaryDirectory(prefix="v75-settlement-") as temporary:
        work = Path(temporary)
        directory = work / "meetings" / meeting_date
        payouts = work / "payouts"
        payouts.mkdir()
        payout_path = payouts / f"{meeting_date}.json"
        if fixtures is None:
            stage_archive(archive_store, meeting_date, directory)
            meeting = meeting_identity(directory)
            stage_official(directory, payout_path, meeting, now)
        else:
            shutil.copytree(fixtures / meeting_date, directory)
            shutil.copyfile(fixture_payouts / payout_path.name, payout_path)
            meeting = meeting_identity(directory)
            status = json.loads((directory / "official/payout-status.json").read_bytes())
            require(status["success"] is True, "Invalid archived payout status response")
            check_payout_status(status["result"], meeting)

        result = replay(directory.parent, payouts, BUDGETS)
        review = sum(not row["settledMeetings"] for row in result)
        report = {
            "schemaVersion": "1.0",
            "raceDate": meeting_date,
            "poolKey": meeting["poolKey"],
            "status": "PARTIAL_REVIEW" if review else "SETTLED",
            "stalltipsAvailable": (directory / "stalltips.json").is_file(),
            "inputSha256": {path.relative_to(directory).as_posix(): sha256(path.read_bytes()).hexdigest()
                            for path in sorted(directory.rglob("*.json"))},
            "results": result,
        }
        key = f"{REPORT_PREFIX}/{meeting['raceDayKey']}-V75-{meeting['raceNumbers'][0]}.json"
        body = (json.dumps(report, ensure_ascii=False, indent=2) + "\n").encode()
        if sink.put_if_absent(key, body, content_type="application/json"):
            return {"status": "CREATED", "key": key, "reportStatus": report["status"]}
        if sink.get_bytes(key) == body:
            return {"status": "UNCHANGED", "key": key, "reportStatus": report["status"]}
        raise PublishedReportConflict(f"Published report differs from current inputs or evaluation: {key}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", type=date.fromisoformat, action="append",
                        help="Explicit date to evaluate; repeat for multiple dates")
    parser.add_argument("--lookback-days", type=int, default=14,
                        help="Core archive date range including today when --date is omitted")
    parser.add_argument("--fixtures", type=Path)
    parser.add_argument("--fixture-payouts", type=Path)
    output = parser.add_mutually_exclusive_group(required=True)
    output.add_argument("--output", type=Path, help="Write reports to this local directory")
    output.add_argument("--write-s3", action="store_true", help=f"Publish reports under {REPORT_PREFIX}/")
    args = parser.parse_args()
    if bool(args.fixtures) != bool(args.fixture_payouts) or (args.fixtures and args.write_s3):
        parser.error("Fixture mode requires both fixture paths and local output")
    if args.lookback_days < 1:
        parser.error("--lookback-days must be positive")
    now = datetime.now(OSLO)
    archive_store = Boto3ObjectStore.from_env() if not args.fixtures else None
    sink = archive_store if args.write_s3 else AtomicLocalStore(args.output)
    if args.date:
        dates = sorted({value.isoformat() for value in args.date})
    elif args.fixtures:
        dates = sorted(path.name for path in args.fixtures.iterdir() if path.is_dir())
    else:
        earliest = (now.date() - timedelta(days=args.lookback_days - 1)).isoformat()
        dates = [prefix.strip("/").split("/")[-1] for prefix in prefixes(archive_store, "core/")]
        dates = [value for value in dates if earliest <= value <= now.date().isoformat()]

    failed = False
    for meeting_date in dates:
        try:
            result = settle_date(meeting_date, archive_store=archive_store, fixtures=args.fixtures,
                                 fixture_payouts=args.fixture_payouts, sink=sink, now=now)
        except Pending as exc:
            result = {"status": "PENDING", "reason": str(exc)}
        except PublishedReportConflict as exc:
            result = {"status": "REVIEW_REQUIRED", "reason": str(exc)}
        except (OSError, URLError, BotoCoreError, ClientError) as exc:
            result = {"status": "RETRY", "reason": type(exc).__name__}
            failed = True
        except (ValueError, KeyError, TypeError, ArithmeticError, AssertionError) as exc:
            result = {"status": "REVIEW_REQUIRED", "reason": str(exc)}
            failed = True
        print(json.dumps({"date": meeting_date, **result}, ensure_ascii=False), flush=True)
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
