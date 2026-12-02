import unittest
from unittest.mock import patch
from queue_v75_notification_s3 import Boto3ObjectStore

class RetryPolicyTest(unittest.TestCase):
    def test_cancellation_retries(self):
        response = (None, {"Error": {"Code": "RequestCanceled"}})
        with patch("queue_v75_notification_s3.random.uniform", return_value=1):
            for attempt in range(1, 5):
                self.assertEqual(Boto3ObjectStore._retry_request_canceled(response, attempt), 2 ** (attempt - 1))
        self.assertIsNone(Boto3ObjectStore._retry_request_canceled(response, 5))

    def test_permanent_errors_not_retried_by_custom_policy(self):
        for code in ("AccessDenied", "NoSuchKey", "PreconditionFailed"):
            self.assertIsNone(Boto3ObjectStore._retry_request_canceled((None, {"Error": {"Code": code}})))

    def test_no_response(self):
        self.assertIsNone(Boto3ObjectStore._retry_request_canceled(None))

if __name__ == "__main__":
    unittest.main()
