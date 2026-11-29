"""Prometheus metrics exposed at /metrics."""

from prometheus_client import Counter, Histogram

HTTP_REQUESTS = Counter(
    "corebank_http_requests_total",
    "HTTP requests by method, route and status code",
    ["method", "route", "status"],
)

HTTP_LATENCY = Histogram(
    "corebank_http_request_duration_seconds",
    "HTTP request latency by method and route",
    ["method", "route"],
    buckets=(0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0),
)

TRANSFERS = Counter(
    "corebank_transfers_total",
    "Transfer attempts by outcome",
    ["outcome"],  # success | replayed | insufficient_funds | invalid | not_found | conflict
)

TRANSFER_AMOUNT = Counter(
    "corebank_transfer_amount_minor_total",
    "Total money moved, in minor units",
    ["currency"],
)
