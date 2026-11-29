<div align="center">

# Sentimo

**A production-grade ledger service, built and operated like core banking infrastructure.**

[![CI](https://github.com/kronjuvel1/sentimo/actions/workflows/ci.yml/badge.svg)](https://github.com/kronjuvel1/sentimo/actions/workflows/ci.yml)
![Python](https://img.shields.io/badge/python-3.12-3776AB?logo=python&logoColor=white)
![Kubernetes](https://img.shields.io/badge/kubernetes-k3s-326CE5?logo=kubernetes&logoColor=white)
![Terraform](https://img.shields.io/badge/terraform-AWS-7B42BC?logo=terraform&logoColor=white)
![Ansible](https://img.shields.io/badge/ansible-RHEL-EE0000?logo=ansible&logoColor=white)

**[See how it works: interactive walkthrough](https://kronjuvel1.github.io/sentimo/)**

[Overview](#overview) · [Architecture](#architecture) · [Getting started](#getting-started) · [API](#api-reference) · [CI/CD](#cicd) · [Operations](#operations)

</div>

---

## Overview

Sentimo is a ledger API for accounts and transfers, together with the platform that builds, secures, deploys and monitors it. The name is Filipino for *centavo*, the unit every amount in the ledger is stored in.

The service itself is intentionally compact; the engineering effort is in how it runs:

- **Correct by design.** Integer minor-unit amounts, idempotent transfers, and ordered row locking for safe concurrent writes.
- **Automated delivery.** Every change is linted, tested, scanned for vulnerabilities and deployed to a disposable Kubernetes cluster before it can ship.
- **Hardened runtime.** Non-root containers, restricted Pod Security, default-deny network policies, and a CIS-style hardened RHEL-family host.
- **Infrastructure as code.** AWS resources in Terraform, host configuration in Ansible, workloads in Kustomize.
- **Observable and supportable.** Prometheus metrics, golden-signal alerts, a Grafana dashboard, structured logs, and an on-call runbook.

## Architecture

```mermaid
flowchart LR
  dev[Developer] -->|pull request| gh[GitHub]
  subgraph CI["GitHub Actions"]
    t[Lint + tests] --> b[Container build]
    i[IaC validation] --> b
    b --> s[Trivy scan]
    s --> e[Ephemeral kind cluster + load test]
    s -->|main| r[(GHCR)]
  end
  gh --> CI
  subgraph AWS["AWS · ap-southeast-1"]
    tf[Terraform] --> ec2[EC2 · Amazon Linux 2023]
    ans[Ansible hardening + k3s] --> ec2
    subgraph k3s["k3s · namespace sentimo"]
      ing[Traefik ingress] --> api[sentimo-api\nHPA · PDB · NetworkPolicy]
      api --> pg[(PostgreSQL)]
    end
    ec2 --- k3s
  end
  r -->|approved deploy · auto-rollback| k3s
  prom[Prometheus] -->|/metrics| api
  graf[Grafana] --> prom
```

## Tech stack

| Layer | Technology |
| --- | --- |
| Application | Python 3.12, FastAPI, SQLAlchemy 2.0, PostgreSQL 16 |
| Containers | Docker multi-stage build on python:3.12-slim, non-root (UID 10001) |
| Orchestration | Kubernetes (k3s, k3d, kind), Kustomize, Traefik |
| Infrastructure | Terraform (AWS EC2, security groups, budgets) |
| Configuration | Ansible (SSH, sysctl, auditd, SELinux, automatic patching, k3s) |
| CI/CD | GitHub Actions, GHCR, Trivy, hadolint, kubeconform, Dependabot |
| Observability | Prometheus, alerting rules, Grafana, JSON structured logging |

## Getting started

Three deployment targets are supported. Each one is self-contained.

### 1. Local stack — Docker Compose

**Requires:** Docker

```bash
make up      # API, PostgreSQL, Prometheus, Grafana
make load    # generate two minutes of traffic
make down    # stop the stack
```

| Service | URL |
| --- | --- |
| API (OpenAPI docs) | http://localhost:8000/docs |
| Prometheus | http://localhost:9090 |
| Grafana | http://localhost:3000 — *Sentimo · Service Overview* |

### 2. Local Kubernetes — k3d

**Requires:** Docker, [k3d](https://k3d.io), kubectl

```bash
make k8s-up       # create a 2-node cluster, build, deploy and smoke-test
kubectl -n sentimo get pods,hpa,pdb,networkpolicy
make k8s-down     # delete the cluster
```

The API is served at http://sentimo.localhost:8080/docs.

### 3. Cloud — AWS

**Requires:** AWS account and CLI, Terraform ≥ 1.6, Ansible, an SSH key pair

```bash
cp infra/terraform/terraform.tfvars.example infra/terraform/terraform.tfvars
# set admin_cidr to your public IP, optionally budget_alert_email

make infra-apply   # provision the EC2 node, security group and budget alert
make bootstrap     # harden the host, install k3s, fetch the kubeconfig

export KUBECONFIG=$PWD/infra/ansible/kubeconfig
PW=$(openssl rand -base64 24)
kubectl create namespace sentimo
kubectl -n sentimo create secret generic sentimo-db \
  --from-literal=POSTGRES_PASSWORD="$PW" \
  --from-literal=DATABASE_URL="postgresql+psycopg://sentimo:$PW@postgres:5432/sentimo"
kubectl apply -k k8s/overlays/prod

make infra-destroy # tear everything down
```

> [!NOTE]
> The default `t3.micro` instance with a 20 GB gp3 volume is sized for the AWS free tier. Free-tier terms vary by account, and public IPv4 addresses may be billed. Setting `budget_alert_email` enables a monthly cost alert.

### Development

```bash
make venv    # create a virtualenv with dev dependencies
make lint    # ruff lint and format check
make test    # pytest with coverage
make run     # run the API on SQLite with hot reload
```

Run `make help` to list every target.

## API reference

All amounts are integers in minor units (centavos). Interactive documentation is available at `/docs`.

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/accounts` | Open an account with an optional initial deposit |
| `GET` | `/accounts/{account_id}` | Retrieve an account and its balance |
| `GET` | `/accounts/{account_id}/transfers` | List transfers for an account |
| `POST` | `/transfers` | Move funds between accounts (requires `Idempotency-Key`) |
| `GET` | `/healthz` | Liveness probe |
| `GET` | `/readyz` | Readiness probe (checks database connectivity) |
| `GET` | `/version` | Running build version |
| `GET` | `/metrics` | Prometheus metrics |

**Example**

```bash
curl -s -X POST localhost:8000/accounts -H 'Content-Type: application/json' \
  -d '{"owner_name":"Ana","initial_deposit_minor":100000}'

curl -s -X POST localhost:8000/transfers -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: 7f3c2a1e-0001' \
  -d '{"from_account_id":1,"to_account_id":2,"amount_minor":2500}'
```

Retrying a transfer with the same `Idempotency-Key` returns the original result without moving funds again. Reusing a key with a different payload returns `409 Conflict`.

| Status | Meaning |
| --- | --- |
| `201` | Transfer created |
| `200` | Idempotent replay of an existing transfer |
| `404` | Account not found |
| `409` | Idempotency key reused with a different request |
| `422` | Invalid transfer or insufficient funds |

## CI/CD

**Continuous integration** (`.github/workflows/ci.yml`) runs on every pull request and push to `main`:

| Stage | Checks |
| --- | --- |
| Test | ruff lint and format, pytest with an 80% coverage gate |
| IaC | hadolint, `terraform validate`, kubeconform (Kubernetes 1.31), Ansible syntax check |
| Build | Container build, Trivy scan failing on fixable HIGH/CRITICAL CVEs, SARIF upload to GitHub Security |
| End-to-end | Deploy to an ephemeral kind cluster, run load, verify metrics |
| Publish | Push to GHCR tagged with the commit SHA and `latest` (`main` only) |

**Continuous delivery** (`.github/workflows/deploy.yml`) promotes a specific image SHA to the AWS cluster behind a `production` environment approval. It waits for the rollout, verifies the running version, and rolls back automatically on failure.

<details>
<summary>Deployment prerequisites</summary>

1. Create a `production` environment under repository settings, with required reviewers.
2. Add the `KUBECONFIG_B64` secret: `base64 -w0 infra/ansible/kubeconfig`.
3. Make the GHCR package public, or configure an image pull secret.

</details>

## Operations

**Monitoring.** The API exports request rate, error rate and latency by route template, along with transfer outcomes and volume. The Grafana dashboard is provisioned automatically.

**Alerting.** Prometheus rules in `monitoring/prometheus/alerts.yml`:

| Alert | Severity | Condition |
| --- | --- | --- |
| `SentimoDown` | critical | API target unreachable for 1 minute |
| `SentimoHighErrorRate` | critical | More than 5% of requests return 5xx for 5 minutes |
| `SentimoSlowTransfers` | warning | p95 transfer latency above 500 ms for 10 minutes |
| `SentimoTransferFailuresSpike` | warning | More than 30% of transfers rejected for 10 minutes |

**Runbook.** Each alert has a diagnosis and remediation procedure in [`docs/runbook.md`](docs/runbook.md).

**Security.**

- Containers run as non-root with a read-only root filesystem and all capabilities dropped.
- The namespace enforces the `restricted` Pod Security Standard; network policies default to deny.
- SSH and the Kubernetes API are reachable only from an allow-listed admin CIDR.
- EC2 enforces IMDSv2 and encrypts its root volume.
- No secrets are committed; production credentials are created on the cluster.
- Dependabot keeps Python packages, base images, Actions and Terraform providers up to date.

## Project structure

```
.
├── app/                  FastAPI service, tests, Dockerfile
├── k8s/
│   ├── base/             Namespace, API, PostgreSQL, network policies
│   └── overlays/         dev (k3d/kind) and prod (AWS) configuration
├── infra/
│   ├── terraform/        AWS node, security group, budget
│   └── ansible/          Host hardening and k3s roles
├── monitoring/           Prometheus config and alerts, Grafana dashboards
├── scripts/              k3d helpers and load generator
├── docs/runbook.md       On-call runbook
├── site/                 Interactive showcase, published to GitHub Pages
└── .github/              CI, deploy workflows and Dependabot
```

## Author

**Roberto Santos** · Systems Engineer, IBM Power / IBM i / AIX / RHEL
[LinkedIn](https://linkedin.com/in/roberto-santos1/) · [Portfolio](https://kronjuvel1.github.io)
