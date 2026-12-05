import asyncio
import logging
import os
import uuid
from typing import Optional
import cloudinary
import cloudinary.uploader
import boto3
import httpx
from botocore.config import Config
from app.core.config import settings

logger = logging.getLogger("zolexora.storage")

MAX_UPLOAD_BYTES = 10 * 1024 * 1024


class StorageError(RuntimeError):
    """Raised when an upload cannot be completed."""

# Configure Cloudinary if credentials exist
if settings.CLOUDINARY_URL:
    try:
        cloudinary.config(cloudinary_url=settings.CLOUDINARY_URL)
    except Exception as e:
        logger.warning(f"Could not initialize Cloudinary from CLOUDINARY_URL: {e}")
elif settings.CLOUDINARY_CLOUD_NAME:
    cloudinary.config(cloud_name=settings.CLOUDINARY_CLOUD_NAME)


def get_r2_client():
    """Returns a boto3 S3 client configured for Cloudflare R2."""
    if not (settings.R2_ACCESS_KEY_ID and settings.R2_SECRET_ACCESS_KEY and settings.CLOUDFLARE_ACCOUNT_ID):
        return None

    endpoint = settings.R2_ENDPOINT_URL or f"https://{settings.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com"
    return boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id=settings.R2_ACCESS_KEY_ID,
        aws_secret_access_key=settings.R2_SECRET_ACCESS_KEY,
        config=Config(signature_version="s3v4"),
        region_name="auto",
    )


async def upload_image_to_cloudinary(
    file_bytes: bytes,
    folder: str = "zolexora/avatars",
    public_id: Optional[str] = None,
) -> str:
    """Uploads an image (photo, avatar) to Cloudinary and returns secure URL.
    Raises StorageError on failure so callers never persist a fake URL."""
    if not (settings.CLOUDINARY_URL or settings.CLOUDINARY_CLOUD_NAME):
        raise StorageError("Cloudinary is not configured")
    pid = public_id or f"img_{uuid.uuid4().hex}"
    try:
        res = await asyncio.to_thread(
            cloudinary.uploader.upload,
            file_bytes,
            folder=folder,
            public_id=pid,
            overwrite=True,
            resource_type="image",
        )
    except Exception as e:
        raise StorageError(f"Cloudinary upload failed: {e}") from e
    url = res.get("secure_url")
    if not url:
        raise StorageError("Cloudinary upload returned no URL")
    return url


async def upload_document_to_r2(
    file_bytes: bytes,
    file_name: str,
    content_type: str = "application/pdf",
    folder: str = "documents",
) -> str:
    """Uploads a compliance document/invoice to Cloudflare R2 and returns asset URL.
    Raises StorageError on failure so callers never persist a fake URL."""
    client = get_r2_client()
    if not client or not settings.R2_BUCKET_NAME or not settings.R2_PUBLIC_BASE_URL:
        raise StorageError("Cloudflare R2 is not configured")

    # Strip any path components from the client-supplied name
    safe_name = os.path.basename(file_name).replace(" ", "_") or "file"
    key = f"{folder}/{uuid.uuid4().hex}_{safe_name}"
    try:
        # boto3 is blocking; keep it off the event loop
        await asyncio.to_thread(
            client.put_object,
            Bucket=settings.R2_BUCKET_NAME,
            Key=key,
            Body=file_bytes,
            ContentType=content_type,
        )
    except Exception as e:
        raise StorageError(f"Cloudflare R2 upload failed: {e}") from e
    return f"{settings.R2_PUBLIC_BASE_URL.rstrip('/')}/{key}"


async def download_document_bytes(url: str) -> Optional[bytes]:
    """Downloads a compliance document from R2 (by key) or via HTTP GET."""
    if not url:
        return None
    base = (settings.R2_PUBLIC_BASE_URL or "").rstrip("/")
    client = get_r2_client()
    if base and client and settings.R2_BUCKET_NAME and url.startswith(base + "/"):
        key = url[len(base) + 1 :]
        try:
            obj = await asyncio.to_thread(
                client.get_object,
                Bucket=settings.R2_BUCKET_NAME,
                Key=key,
            )
            return await asyncio.to_thread(obj["Body"].read)
        except Exception as e:
            logger.warning(f"R2 get_object failed for {key}, falling back to HTTP: {e}")

    from urllib.parse import urlparse
    parsed = urlparse(url)
    allowed_host = urlparse(base).hostname if base else None
    if parsed.scheme != "https" or not parsed.hostname or (allowed_host and parsed.hostname != allowed_host):
        logger.warning("Blocked non-allowlisted document download URL host/scheme")
        return None

    try:
        async with httpx.AsyncClient(timeout=20.0, follow_redirects=False) as http:
            resp = await http.get(url)
            if resp.status_code == 200:
                return resp.content
    except Exception as e:
        logger.warning(f"HTTP download failed for {url}: {e}")
    return None
