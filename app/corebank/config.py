"""Runtime configuration, read from environment variables (12-factor style)."""

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    database_url: str
    log_level: str
    app_env: str
    version: str


def get_settings() -> Settings:
    from corebank import __version__

    return Settings(
        # SQLite keeps local dev and unit tests dependency-free; Postgres is used in
        # docker-compose, Kubernetes and the cloud deployment.
        database_url=os.getenv("DATABASE_URL", "sqlite:///./corebank.db"),
        log_level=os.getenv("LOG_LEVEL", "INFO"),
        app_env=os.getenv("APP_ENV", "local"),
        version=os.getenv("APP_VERSION", __version__),
    )
