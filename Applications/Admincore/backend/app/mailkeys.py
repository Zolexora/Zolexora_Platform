"""Per-product credentials for the machine-to-machine email dispatch API."""
import hmac
import os
import re
from dataclasses import dataclass


_PRODUCT = re.compile(r"^[a-z0-9][a-z0-9._-]{0,79}$")
_SECRET = re.compile(r"^[A-Za-z0-9_-]{32,256}$")


@dataclass(frozen=True)
class ProductEmailKey:
    secret: str
    daily_limit: int


def _load_product_keys(raw: str) -> dict[str, ProductEmailKey]:
    if not raw.strip():
        return {}
    keys: dict[str, ProductEmailKey] = {}
    seen_secrets: set[str] = set()
    for pair in raw.split(","):
        pair = pair.strip()
        if not pair:
            raise RuntimeError("EMAIL_PRODUCT_KEYS cannot contain empty entries")
        product, separator, credential = pair.partition("=")
        secret, limit_separator, raw_limit = credential.rpartition(":")
        if (
            not separator
            or not _PRODUCT.fullmatch(product)
            or not _SECRET.fullmatch(secret)
            or not limit_separator
            or not raw_limit.isdigit()
            or int(raw_limit) < 1
        ):
            raise RuntimeError(
                "EMAIL_PRODUCT_KEYS must contain product=key:daily_limit pairs "
                "with lowercase product slugs, URL-safe keys of 32-256 characters, and positive limits"
            )
        if product in keys:
            raise RuntimeError(f"EMAIL_PRODUCT_KEYS contains duplicate product {product!r}")
        if secret in seen_secrets:
            raise RuntimeError("EMAIL_PRODUCT_KEYS must use a different key for each product")
        seen_secrets.add(secret)
        keys[product] = ProductEmailKey(secret=secret, daily_limit=int(raw_limit))
    return keys


EMAIL_PRODUCT_KEYS = _load_product_keys(os.environ.get("EMAIL_PRODUCT_KEYS", ""))


def verify_product_email_key(product: str, supplied: str) -> bool:
    expected = EMAIL_PRODUCT_KEYS.get(product)
    return bool(expected and _SECRET.fullmatch(supplied) and hmac.compare_digest(expected.secret, supplied))
