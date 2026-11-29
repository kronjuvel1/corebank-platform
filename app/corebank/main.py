"""HTTP API for the CoreBank ledger."""

import json
import logging
import sys
import time
from collections.abc import Iterator
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Header, Request, Response
from fastapi.responses import JSONResponse
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest
from sqlalchemy.orm import Session

from corebank import ledger
from corebank.config import Settings, get_settings
from corebank.db import Database
from corebank.metrics import HTTP_LATENCY, HTTP_REQUESTS, TRANSFER_AMOUNT, TRANSFERS
from corebank.schemas import AccountCreate, AccountOut, TransferCreate, TransferOut


class JsonFormatter(logging.Formatter):
    """One JSON object per line, so Loki/CloudWatch/ELK can parse logs without regex."""

    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "ts": self.formatTime(record, "%Y-%m-%dT%H:%M:%S%z"),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
        }
        payload.update(getattr(record, "extra_fields", {}))
        return json.dumps(payload)


def configure_logging(level: str) -> logging.Logger:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    logger = logging.getLogger("corebank")
    logger.handlers = [handler]
    logger.setLevel(level)
    logger.propagate = False
    return logger


OUTCOME_BY_ERROR = {
    ledger.InsufficientFunds: "insufficient_funds",
    ledger.InvalidTransfer: "invalid",
    ledger.AccountNotFound: "not_found",
    ledger.IdempotencyConflict: "conflict",
}


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    log = configure_logging(settings.log_level)
    database = Database(settings.database_url)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        database.create_all()
        log.info("startup", extra={"extra_fields": {"env": settings.app_env, "version": settings.version}})
        yield

    app = FastAPI(title="CoreBank Ledger API", version=settings.version, lifespan=lifespan)

    def get_db() -> Iterator[Session]:
        yield from database.session()

    @app.middleware("http")
    async def observe(request: Request, call_next):
        start = time.perf_counter()
        response = await call_next(request)
        elapsed = time.perf_counter() - start
        # Use the route template (/accounts/{account_id}) rather than the raw path,
        # otherwise every account id becomes a new time series (cardinality explosion).
        route = getattr(request.scope.get("route"), "path", "unmatched")
        HTTP_REQUESTS.labels(request.method, route, str(response.status_code)).inc()
        HTTP_LATENCY.labels(request.method, route).observe(elapsed)
        if route not in ("/metrics", "/healthz", "/readyz"):
            log.info(
                "request",
                extra={
                    "extra_fields": {
                        "method": request.method,
                        "route": route,
                        "status": response.status_code,
                        "duration_ms": round(elapsed * 1000, 2),
                    }
                },
            )
        return response

    @app.exception_handler(ledger.LedgerError)
    async def ledger_error(_: Request, exc: ledger.LedgerError):
        return JSONResponse(status_code=exc.status_code, content={"detail": str(exc)})

    # --- Operational endpoints -------------------------------------------------
    @app.get("/healthz", tags=["ops"])
    def healthz():
        """Liveness: the process is up. Kubernetes restarts the pod if this fails."""
        return {"status": "ok"}

    @app.get("/readyz", tags=["ops"])
    def readyz():
        """Readiness: dependencies are reachable. Kubernetes stops routing traffic if this fails."""
        if not database.ping():
            return JSONResponse(status_code=503, content={"status": "database unavailable"})
        return {"status": "ready"}

    @app.get("/version", tags=["ops"])
    def version():
        return {"version": settings.version, "env": settings.app_env}

    @app.get("/metrics", tags=["ops"])
    def metrics():
        return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)

    # --- Business endpoints ----------------------------------------------------
    @app.post("/accounts", response_model=AccountOut, status_code=201, tags=["accounts"])
    def open_account(body: AccountCreate, db: Session = Depends(get_db)):
        return ledger.create_account(db, body.owner_name, body.currency, body.initial_deposit_minor)

    @app.get("/accounts/{account_id}", response_model=AccountOut, tags=["accounts"])
    def read_account(account_id: int, db: Session = Depends(get_db)):
        return ledger.get_account(db, account_id)

    @app.get("/accounts/{account_id}/transfers", response_model=list[TransferOut], tags=["accounts"])
    def account_transfers(account_id: int, db: Session = Depends(get_db)):
        return ledger.list_transfers(db, account_id)

    @app.post("/transfers", response_model=TransferOut, tags=["transfers"])
    def make_transfer(
        body: TransferCreate,
        response: Response,
        idempotency_key: str = Header(..., alias="Idempotency-Key", min_length=8, max_length=64),
        db: Session = Depends(get_db),
    ):
        try:
            record, created = ledger.transfer(
                db, idempotency_key, body.from_account_id, body.to_account_id, body.amount_minor
            )
        except ledger.LedgerError as exc:
            TRANSFERS.labels(OUTCOME_BY_ERROR.get(type(exc), "error")).inc()
            raise
        if created:
            TRANSFERS.labels("success").inc()
            TRANSFER_AMOUNT.labels(record.currency).inc(record.amount_minor)
            response.status_code = 201
        else:
            TRANSFERS.labels("replayed").inc()
            response.status_code = 200
        return record

    return app


app = create_app()
