"""Run jobs sealed for the runner engine: compact JWE, alg ECDH-ES with X25519, enc A256GCM.

The dashboard seals a job to the engine's public key; only the engine opens it. The ticket's jti is bound into the
protected header (and so into the AEAD). The format is fixed by a test vector.
"""

import base64
import hashlib
import json
import os

from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

MAX_SEALED = 4 * 1024 * 1024


class SealError(Exception):
    """A job that cannot be opened. str(exc) is a fixed reason code."""


def _b64u(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _b64u_decode(text):
    text = str(text)
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _concat_kdf(z, enc="A256GCM", bits=256):
    """RFC 7518 §4.6.2, empty PartyU/PartyV: one SHA-256 round is enough for 256 bits."""
    alg = enc.encode()
    other = len(alg).to_bytes(4, "big") + alg + bytes(4) + bytes(4) + bits.to_bytes(4, "big")
    return hashlib.sha256((1).to_bytes(4, "big") + z + other).digest()


def public_raw(public_key):
    return public_key.public_bytes(Encoding.Raw, PublicFormat.Raw)


def load_public(b64_key):
    raw = base64.b64decode(b64_key)
    if len(raw) != 32:
        raise ValueError("X25519 public key must be 32 bytes")
    return X25519PublicKey.from_public_bytes(raw)


def load_private(b64_key):
    raw = base64.b64decode(b64_key)
    if len(raw) != 32:
        raise ValueError("X25519 private key must be 32 bytes")
    return X25519PrivateKey.from_private_bytes(raw)


def seal(job, public_key, jti, _ephemeral=None, _iv=None):
    """Compact JWE of the job dict for the engine."""
    eph = _ephemeral or X25519PrivateKey.generate()
    header = {"alg": "ECDH-ES", "enc": "A256GCM", "jti": str(jti), "epk": {"kty": "OKP", "crv": "X25519", "x": _b64u(public_raw(eph.public_key()))}}
    head = _b64u(json.dumps(header, separators=(",", ":")).encode())
    key = _concat_kdf(eph.exchange(public_key))
    iv = _iv or os.urandom(12)
    ct = AESGCM(key).encrypt(iv, json.dumps(job, separators=(",", ":")).encode(), head.encode())
    return ".".join((head, "", _b64u(iv), _b64u(ct[:-16]), _b64u(ct[-16:])))


def open_sealed(token, private_key, jti):
    """The job dict, else SealError. jti must match the ticket the job came with."""
    if not isinstance(token, str) or len(token) > MAX_SEALED:
        raise SealError("malformed")
    parts = token.split(".")
    if len(parts) != 5 or parts[1] != "":
        raise SealError("malformed")
    try:
        header = json.loads(_b64u_decode(parts[0]))
        epk = header["epk"]
        if header.get("alg") != "ECDH-ES" or header.get("enc") != "A256GCM" or epk.get("kty") != "OKP" or epk.get("crv") != "X25519":
            raise SealError("bad_alg")
        peer = X25519PublicKey.from_public_bytes(_b64u_decode(epk["x"]))
        iv, ct, tag = (_b64u_decode(p) for p in parts[2:])
    except SealError:
        raise
    except (ValueError, KeyError, TypeError, AttributeError):
        raise SealError("malformed") from None
    if str(header.get("jti")) != str(jti):
        raise SealError("jti_mismatch")
    try:
        plain = AESGCM(_concat_kdf(private_key.exchange(peer))).decrypt(iv, ct + tag, parts[0].encode())
        job = json.loads(plain)
    except Exception:  # noqa: BLE001 - any failure is the same fixed code
        raise SealError("bad_seal") from None
    if not isinstance(job, dict):
        raise SealError("bad_seal")
    return job
