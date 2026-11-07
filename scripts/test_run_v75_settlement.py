from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from run_v75_settlement import AtomicLocalStore, Pending, check_payout_status


class SettlementJobTest(unittest.TestCase):
    def test_concurrent_writers_publish_once(self):
        with TemporaryDirectory() as directory:
            store = AtomicLocalStore(Path(directory))
            key = "settlements/v1/test.json"
            body = b'{"complete": true}\n'
            with ThreadPoolExecutor(4) as pool:
                writes = list(pool.map(
                    lambda _: store.put_if_absent(key, body, content_type="application/json"), range(8),
                ))
            self.assertEqual(writes.count(True), 1)
            self.assertEqual(store.get_bytes(key), body)
            self.assertEqual(list((Path(directory) / "settlements/v1").iterdir()),
                             [Path(directory) / key])

    def test_open_pool_can_be_retried_after_pending(self):
        meeting = {"poolKey": "example#V75#2", "raceNumbers": list(range(2, 9))}
        status = {"raceDayWasAbandoned": False, "poolKeysOpenedForPay": [meeting["poolKey"]],
                  "racesOpenedForPay": list(range(2, 8))}
        with self.assertRaises(Pending):
            check_payout_status(status, meeting)
        status["racesOpenedForPay"].append(8)
        check_payout_status(status, meeting)


if __name__ == "__main__":
    unittest.main()
