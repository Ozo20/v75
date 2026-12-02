import io
import unittest
from unittest.mock import patch
from botocore.awsrequest import AWSResponse
from botocore.exceptions import ClientError
from queue_v75_notification_s3 import Boto3ObjectStore

class Raw(io.BytesIO):
    def stream(self, amt=1024, decode_content=False):
        while True:
            chunk = self.read(amt)
            if not chunk:
                break
            yield chunk

def response(status, body):
    return AWSResponse("https://example.invalid", status,
                       {"content-length": str(len(body)), "content-type": "application/xml"},
                       Raw(body))

def canceled():
    return response(400, b"<Error><Code>RequestCanceled</Code><Message>Request is canceled</Message></Error>")

class S3RetryIntegrationTest(unittest.TestCase):
    def setUp(self):
        self.store = Boto3ObjectStore(bucket="test-bucket", endpoint="https://example.invalid",
                                      region="us-east-1", access_key_id="test", secret_access_key="test")
        self.addCleanup(self.store.client.close)

    def test_get_recovers(self):
        with patch.object(self.store.client._endpoint.http_session, "send",
                          side_effect=[canceled(), response(200, b"abc")]) as send:
            with patch("botocore.endpoint.time.sleep"):
                self.assertEqual(self.store.get_bytes("test"), b"abc")
            self.assertEqual(send.call_count, 2)

    def test_get_exhausted(self):
        with patch.object(self.store.client._endpoint.http_session, "send",
                          side_effect=[canceled() for _ in range(5)]) as send:
            with patch("botocore.endpoint.time.sleep"):
                with self.assertRaises(ClientError):
                    self.store.get_bytes("test")
            self.assertEqual(send.call_count, 5)

    def test_list_recovers(self):
        body = b"<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>"
        with patch.object(self.store.client._endpoint.http_session, "send",
                          side_effect=[canceled(), response(200, body)]) as send:
            with patch("botocore.endpoint.time.sleep"):
                pages = list(self.store.client.get_paginator("list_objects_v2").paginate(Bucket=self.store.bucket))
            self.assertEqual(len(pages), 1)
            self.assertEqual(send.call_count, 2)

if __name__ == "__main__":
    unittest.main()
