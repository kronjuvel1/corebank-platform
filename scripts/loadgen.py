#!/usr/bin/env python3
"""Generate realistic traffic against the API so dashboards and alerts have data.

Standard library only. Usage:
    python3 scripts/loadgen.py --url http://localhost:8000 --seconds 120
"""

import argparse
import json
import random
import time
import urllib.error
import urllib.request
import uuid


def call(base: str, method: str, path: str, body: dict | None = None, headers: dict | None = None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base + path, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:  # noqa: S310 (trusted local URL)
            return resp.status, json.loads(resp.read() or b"null")
    except urllib.error.HTTPError as err:
        return err.code, None


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="http://localhost:8000")
    parser.add_argument("--seconds", type=int, default=60)
    parser.add_argument("--accounts", type=int, default=20)
    args = parser.parse_args()

    ids = []
    for i in range(args.accounts):
        status, acct = call(
            args.url,
            "POST",
            "/accounts",
            {"owner_name": f"customer-{i}", "initial_deposit_minor": random.randint(10_000, 5_000_000)},
        )
        if status == 201:
            ids.append(acct["id"])
    print(f"opened {len(ids)} accounts")

    end = time.time() + args.seconds
    stats: dict[int, int] = {}
    while time.time() < end:
        src, dst = random.sample(ids, 2)
        roll = random.random()
        if roll < 0.05:
            dst = src  # invalid on purpose
        amount = random.randint(100, 2_000_000)
        key = uuid.uuid4().hex
        status, _ = call(
            args.url,
            "POST",
            "/transfers",
            {"from_account_id": src, "to_account_id": dst, "amount_minor": amount},
            {"Idempotency-Key": key},
        )
        stats[status] = stats.get(status, 0) + 1
        if roll > 0.95:  # simulate a client retry
            call(
                args.url,
                "POST",
                "/transfers",
                {"from_account_id": src, "to_account_id": dst, "amount_minor": amount},
                {"Idempotency-Key": key},
            )
        call(args.url, "GET", f"/accounts/{random.choice(ids)}")
        time.sleep(random.uniform(0.02, 0.1))
    print("transfer responses by status:", dict(sorted(stats.items())))


if __name__ == "__main__":
    main()
