"""Ledger operations: the business logic, kept separate from the HTTP layer."""

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from corebank.models import Account, Transfer


class LedgerError(Exception):
    status_code = 400


class AccountNotFound(LedgerError):
    status_code = 404


class InsufficientFunds(LedgerError):
    status_code = 422


class InvalidTransfer(LedgerError):
    status_code = 422


class IdempotencyConflict(LedgerError):
    status_code = 409


def create_account(db: Session, owner_name: str, currency: str, initial_deposit_minor: int) -> Account:
    account = Account(owner_name=owner_name, currency=currency, balance_minor=initial_deposit_minor)
    db.add(account)
    db.commit()
    db.refresh(account)
    return account


def get_account(db: Session, account_id: int) -> Account:
    account = db.get(Account, account_id)
    if account is None:
        raise AccountNotFound(f"account {account_id} not found")
    return account


def _find_by_key(db: Session, key: str) -> Transfer | None:
    return db.scalar(select(Transfer).where(Transfer.idempotency_key == key))


def _same_request(t: Transfer, from_id: int, to_id: int, amount: int) -> bool:
    return (t.from_account_id, t.to_account_id, t.amount_minor) == (from_id, to_id, amount)


def transfer(
    db: Session, idempotency_key: str, from_id: int, to_id: int, amount_minor: int
) -> tuple[Transfer, bool]:
    """Move money between two accounts atomically.

    Returns (transfer, created). `created` is False when the same Idempotency-Key was
    already processed, in which case the original transfer is returned unchanged.
    """
    existing = _find_by_key(db, idempotency_key)
    if existing is not None:
        if not _same_request(existing, from_id, to_id, amount_minor):
            raise IdempotencyConflict("Idempotency-Key was reused with a different request")
        return existing, False

    if from_id == to_id:
        raise InvalidTransfer("cannot transfer to the same account")
    if amount_minor <= 0:
        raise InvalidTransfer("amount must be positive")

    # Lock both rows in a fixed order (lowest id first). Two concurrent transfers
    # A->B and B->A therefore never wait on each other in a cycle (no deadlock).
    # SELECT ... FOR UPDATE is ignored by SQLite and enforced by Postgres.
    locked = {
        a.id: a
        for a in db.scalars(
            select(Account)
            .where(Account.id.in_(sorted({from_id, to_id})))
            .order_by(Account.id)
            .with_for_update()
        )
    }
    for account_id in (from_id, to_id):
        if account_id not in locked:
            db.rollback()
            raise AccountNotFound(f"account {account_id} not found")

    source, dest = locked[from_id], locked[to_id]
    if source.currency != dest.currency:
        db.rollback()
        raise InvalidTransfer("cross-currency transfers are not supported")
    if source.balance_minor < amount_minor:
        db.rollback()
        raise InsufficientFunds("insufficient funds")

    source.balance_minor -= amount_minor
    dest.balance_minor += amount_minor
    record = Transfer(
        idempotency_key=idempotency_key,
        from_account_id=from_id,
        to_account_id=to_id,
        amount_minor=amount_minor,
        currency=source.currency,
    )
    db.add(record)
    try:
        db.commit()
    except IntegrityError:
        # Another request with the same key committed first: return its result.
        db.rollback()
        winner = _find_by_key(db, idempotency_key)
        if winner is None:
            raise
        if not _same_request(winner, from_id, to_id, amount_minor):
            raise IdempotencyConflict("Idempotency-Key was reused with a different request") from None
        return winner, False
    db.refresh(record)
    return record, True


def list_transfers(db: Session, account_id: int, limit: int = 50) -> list[Transfer]:
    get_account(db, account_id)
    stmt = (
        select(Transfer)
        .where((Transfer.from_account_id == account_id) | (Transfer.to_account_id == account_id))
        .order_by(Transfer.id.desc())
        .limit(limit)
    )
    return list(db.scalars(stmt))
