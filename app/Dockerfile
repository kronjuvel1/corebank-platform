# syntax=docker/dockerfile:1.7

# ---- Build stage: compile wheels so the runtime image needs no compilers ----
FROM python:3.12-slim AS build
WORKDIR /build
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
COPY requirements.txt .
RUN pip wheel --wheel-dir /wheels -r requirements.txt

# ---- Runtime stage: small, non-root, read-only friendly ----
FROM python:3.12-slim AS runtime
ARG APP_VERSION=dev
LABEL org.opencontainers.image.title="corebank" \
      org.opencontainers.image.description="CoreBank ledger API" \
      org.opencontainers.image.source="https://github.com/kronjuvel1/corebank-platform" \
      org.opencontainers.image.version="${APP_VERSION}"

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    APP_VERSION=${APP_VERSION}

# Pull in Debian security fixes released after the base image was built.
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && rm -rf /var/lib/apt/lists/*

RUN groupadd --system --gid 10001 corebank \
 && useradd --system --uid 10001 --gid corebank --no-create-home --shell /usr/sbin/nologin corebank

WORKDIR /app
COPY --from=build /wheels /wheels
RUN pip install --no-index --find-links=/wheels /wheels/* && rm -rf /wheels
COPY corebank ./corebank

USER 10001
EXPOSE 8000

HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/healthz', timeout=2).status == 200 else 1)"

# One process per container: scale out with more replicas, not more workers.
# (It also keeps Prometheus metrics accurate, since each worker would have its own counters.)
CMD ["uvicorn", "corebank.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
