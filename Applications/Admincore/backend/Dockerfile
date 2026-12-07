# Stage 1: install Python packages into a virtualenv
FROM python:3.12-slim AS builder

RUN python -m venv /opt/venv
COPY Applications/Admincore/backend/installer.txt /tmp/installer.txt
COPY Applications/Admincore/backend/requirements.txt /tmp/requirements.txt
RUN /opt/venv/bin/python -m pip install --quiet --disable-pip-version-check --no-cache-dir \
      --require-hashes --no-deps -r /tmp/installer.txt \
    && /opt/venv/bin/python -m pip install --disable-pip-version-check --no-cache-dir \
      -r /tmp/requirements.txt

# Stage 2: minimal runtime image, non-root
FROM python:3.12-slim AS runner

WORKDIR /app

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PORT=8000 \
    ADMIN_DATA_DIR=/data \
    INFISICAL_CONFIG=/config/infisical.json \
    ADMINCORE_IN_DOCKER=1 \
    PATH="/opt/venv/bin:$PATH"

RUN useradd --system --uid 1001 admin && install -d -m 0700 -o admin -g admin /data
COPY Applications/Admincore/backend/installer.txt /tmp/installer.txt
RUN python -m pip install --quiet --disable-pip-version-check --no-cache-dir \
      --require-hashes --no-deps -r /tmp/installer.txt

COPY --from=builder /opt/venv /opt/venv
COPY Applications/Admincore/backend/app ./app

USER admin
EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
