"""JWE job seal for the cloud engine."""

import base64
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey  # noqa: E402

import jobseal  # noqa: E402

# Fixed vector: engine key seed 0x05*32, ephemeral 0x06*32, iv 0x07*12.
VECTOR = (
    "eyJhbGciOiJFQ0RILUVTIiwiZW5jIjoiQTI1NkdDTSIsImp0aSI6ImotMSIsImVwayI6eyJrdHkiOiJPS1AiLCJjcnYiOiJYMjU1"
    "MTkiLCJ4IjoiOWJMVzVnLVVkLU1Rd3BndHFxYkpFMndRaWhkM3haUi1SSS1qZldnWFJWYyJ9fQ..BwcHBwcHBwcHBwcH.1fOebrn"
    "dY2hY2DNJYpMVohoyg6uoiNPZ2A1WNDsP_wgYQxeHyWCQFqF0Pcn6C5pkd5JK1f7Geya87tx2qDA5fbnD2h0czEQJvnXfE9ss.44"
    "XWHBQJkExe5CB7uCPPwg"
)
VECTOR_JOB = {"kind": "basecheck", "target_url": "https://shop.example.com/", "run_uuid": "r-1"}


class SealTest(unittest.TestCase):
    def setUp(self):
        self.priv = X25519PrivateKey.from_private_bytes(bytes([5]) * 32)
        self.pub = self.priv.public_key()

    def test_roundtrip_and_binding(self):
        tok = jobseal.seal({"kind": "qa", "params": {"pw": "x"}}, self.pub, "j-1")
        header = json.loads(base64.urlsafe_b64decode(tok.split(".")[0] + "=="))
        self.assertEqual(set(header), {"alg", "enc", "jti", "epk"})  # no job data in the clear header
        self.assertEqual(jobseal.open_sealed(tok, self.priv, "j-1")["params"]["pw"], "x")
        for jti, reason in (("j-2", "jti_mismatch"),):
            with self.assertRaises(jobseal.SealError) as ctx:
                jobseal.open_sealed(tok, self.priv, jti)
            self.assertEqual(str(ctx.exception), reason)
        with self.assertRaises(jobseal.SealError):
            jobseal.open_sealed(tok, X25519PrivateKey.generate(), "j-1")
        p = tok.split(".")
        flipped = p[3][:-2] + ("A" if p[3][-2] != "A" else "B") + p[3][-1]
        with self.assertRaises(jobseal.SealError):
            jobseal.open_sealed(".".join(p[:3] + [flipped, p[4]]), self.priv, "j-1")
        with self.assertRaises(jobseal.SealError):
            jobseal.open_sealed("a.b.c", self.priv, "j-1")

    def test_fixed_vector(self):
        tok = jobseal.seal(VECTOR_JOB, self.pub, "j-1", _ephemeral=X25519PrivateKey.from_private_bytes(bytes([6]) * 32), _iv=bytes([7]) * 12)
        self.assertEqual(jobseal.open_sealed(tok, self.priv, "j-1"), VECTOR_JOB)
        # Checked against jwcrypto in both directions (2026-12-25).
        self.assertEqual(tok, VECTOR)


if __name__ == "__main__":
    unittest.main()
