import uuid

import pytest
from fastapi.testclient import TestClient

from corebank.config import Settings
from corebank.main import create_app


@pytest.fixture()
def client(tmp_path):
    settings = Settings(
        database_url=f"sqlite:///{tmp_path / 'test.db'}",
        log_level="WARNING",
        app_env="test",
        version="test",
    )
    with TestClient(create_app(settings)) as c:
        yield c


def open_account(client, name="Juan", deposit=100_000, currency="PHP"):
    r = client.post(
        "/accounts",
        json={"owner_name": name, "currency": currency, "initial_deposit_minor": deposit},
    )
    assert r.status_code == 201, r.text
    return r.json()


def send(client, src, dst, amount, key=None):
    return client.post(
        "/transfers",
        json={"from_account_id": src, "to_account_id": dst, "amount_minor": amount},
        headers={"Idempotency-Key": key or uuid.uuid4().hex},
    )


def test_health_and_readiness(client):
    assert client.get("/healthz").json() == {"status": "ok"}
    assert client.get("/readyz").json() == {"status": "ready"}


def test_open_and_read_account(client):
    acct = open_account(client, deposit=5_000)
    r = client.get(f"/accounts/{acct['id']}")
    assert r.status_code == 200
    assert r.json()["balance_minor"] == 5_000


def test_unknown_account_is_404(client):
    assert client.get("/accounts/9999").status_code == 404


def test_transfer_moves_money(client):
    a = open_account(client, "Ana", 10_000)
    b = open_account(client, "Ben", 0)
    r = send(client, a["id"], b["id"], 2_500)
    assert r.status_code == 201, r.text
    assert client.get(f"/accounts/{a['id']}").json()["balance_minor"] == 7_500
    assert client.get(f"/accounts/{b['id']}").json()["balance_minor"] == 2_500


def test_insufficient_funds_changes_nothing(client):
    a = open_account(client, "Ana", 1_000)
    b = open_account(client, "Ben", 0)
    r = send(client, a["id"], b["id"], 5_000)
    assert r.status_code == 422
    assert client.get(f"/accounts/{a['id']}").json()["balance_minor"] == 1_000
    assert client.get(f"/accounts/{b['id']}").json()["balance_minor"] == 0


def test_retry_with_same_key_does_not_double_charge(client):
    a = open_account(client, "Ana", 10_000)
    b = open_account(client, "Ben", 0)
    key = uuid.uuid4().hex
    first = send(client, a["id"], b["id"], 3_000, key)
    retry = send(client, a["id"], b["id"], 3_000, key)
    assert first.status_code == 201
    assert retry.status_code == 200
    assert retry.json()["id"] == first.json()["id"]
    assert client.get(f"/accounts/{a['id']}").json()["balance_minor"] == 7_000


def test_reused_key_with_different_body_is_conflict(client):
    a = open_account(client, "Ana", 10_000)
    b = open_account(client, "Ben", 0)
    key = uuid.uuid4().hex
    assert send(client, a["id"], b["id"], 1_000, key).status_code == 201
    assert send(client, a["id"], b["id"], 2_000, key).status_code == 409


def test_same_account_and_cross_currency_rejected(client):
    a = open_account(client, "Ana", 10_000, "PHP")
    usd = open_account(client, "Bob", 10_000, "USD")
    assert send(client, a["id"], a["id"], 100).status_code == 422
    assert send(client, a["id"], usd["id"], 100).status_code == 422


def test_missing_idempotency_key_rejected(client):
    a = open_account(client)
    b = open_account(client)
    r = client.post(
        "/transfers", json={"from_account_id": a["id"], "to_account_id": b["id"], "amount_minor": 1}
    )
    assert r.status_code == 422


def test_transfer_history_and_metrics(client):
    a = open_account(client, "Ana", 10_000)
    b = open_account(client, "Ben", 0)
    send(client, a["id"], b["id"], 100)
    send(client, b["id"], a["id"], 50)
    client.get(f"/accounts/{a['id']}")
    history = client.get(f"/accounts/{a['id']}/transfers").json()
    assert len(history) == 2
    body = client.get("/metrics").text
    assert 'corebank_transfers_total{outcome="success"}' in body
    assert 'route="/accounts/{account_id}"' in body
