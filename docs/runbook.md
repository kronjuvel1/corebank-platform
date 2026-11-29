# CoreBank on-call runbook

Each alert in `monitoring/prometheus/alerts.yml` links to a section below.
The rule for a ledger service: **protect correctness first, then availability.**
It is better to reject transfers than to move money wrongly.

Useful commands (Kubernetes):

```bash
kubectl -n corebank get pods -o wide
kubectl -n corebank logs deploy/corebank-api --tail=200
kubectl -n corebank describe pod <pod>
kubectl -n corebank rollout history deployment/corebank-api
kubectl -n corebank rollout undo deployment/corebank-api      # roll back one version
```

---

## CoreBankDown

**Meaning:** Prometheus cannot scrape any API pod for 1 minute.

1. `kubectl -n corebank get pods`: are pods `CrashLoopBackOff`, `Pending`, or `ImagePullBackOff`?
2. **CrashLoopBackOff:** check `kubectl logs --previous`. A recent deploy is the most likely cause, so roll back with `rollout undo`.
3. **ImagePullBackOff:** the image tag doesn't exist, or the GHCR package is private. Check the tag in the deploy run.
4. **Pending:** the node is out of CPU or memory. Run `kubectl describe pod` and check `kubectl top nodes`. On t3.micro, confirm swap is active (`swapon --show`).
5. Confirm the node itself is up: `kubectl get nodes`, and the EC2 status checks in the AWS console.

## CoreBankHighErrorRate

**Meaning:** more than 5% of requests return 5xx for 5 minutes.

1. Check whether it started right after a deploy (`rollout history`). If it did, roll back first and investigate afterwards.
2. Is `/readyz` failing? Then the database is the problem. Check `kubectl -n corebank get pods -l app.kubernetes.io/name=postgres` and the Postgres logs.
3. Look for disk pressure on the Postgres volume: `kubectl exec` into the pod and run `df -h /var/lib/postgresql/data`.
4. Read the structured logs. `status >= 500` lines show the failing route.

## CoreBankSlowTransfers

**Meaning:** p95 latency of `POST /transfers` is above 500 ms for 10 minutes.

1. Check whether traffic went up (Grafana, Requests/s). If the HPA is at max replicas, the node is saturated.
2. Look for lock contention. Transfers lock two account rows (`SELECT ... FOR UPDATE`), so many transfers hitting one "hot" account will queue. Check `pg_stat_activity` for sessions waiting on locks.
3. CPU throttling or swapping on a small node also shows up here. Check `kubectl top pods` and `vmstat 1`.

## CoreBankTransferFailuresSpike

**Meaning:** more than 30% of transfers are being rejected (insufficient funds, invalid, not found, or conflict).

This is a business signal, not an outage. The service is working, but something upstream is not.

1. Break it down by `outcome` in Grafana.
2. A spike in `conflict` means a client is reusing Idempotency-Keys. Contact the client team.
3. A spike in `not_found` or `invalid` usually means a client deployed a bug.
4. A spike in `insufficient_funds` from a few accounts could be abuse. Escalate to fraud/risk.

---

## Post-incident

Write a short blameless postmortem covering timeline, impact, root cause, what went well, and action items. Add a new alert or test so the same failure is caught earlier next time.
