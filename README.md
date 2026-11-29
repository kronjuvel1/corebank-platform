# CoreBank Platform

A small core-banking ledger API, shipped the way a bank would run it in production. It is built, tested, scanned and deployed automatically to Kubernetes, with infrastructure as code, a hardened Linux host, monitoring, alerting and an on-call runbook.

The application is deliberately small. **The platform around it is the point.**

![CI](https://github.com/YOUR_GITHUB_USER/corebank-platform/actions/workflows/ci.yml/badge.svg)

## Architecture

```mermaid
flowchart LR
  dev[Developer] -->|git push / PR| gh[GitHub]
  subgraph CI["GitHub Actions: ci.yml"]
    t[Lint + unit tests] --> b[Docker build]
    i[Terraform / K8s / Ansible / Dockerfile checks] --> b
    b --> s[Trivy vulnerability scan]
    s --> e[Deploy to throwaway kind cluster + load test]
    s -->|main only| r[(GHCR image registry)]
  end
  gh --> CI
  subgraph AWS["AWS free tier · ap-southeast-1"]
    tf[Terraform] --> ec2[EC2 Amazon Linux 2023]
    ans[Ansible: CIS-style hardening + k3s] --> ec2
    subgraph k3s["k3s cluster · namespace corebank"]
      ing[Traefik ingress] --> api[corebank-api pods\nHPA 2-6 · PDB · NetworkPolicy]
      api --> pg[(Postgres StatefulSet)]
    end
    ec2 --- k3s
  end
  r -->|deploy.yml · manual approval · auto-rollback| k3s
  prom[Prometheus + alert rules] -->|scrape /metrics| api
  graf[Grafana dashboard] --> prom
```

## What this project demonstrates

| Skill area | Where it lives |
| --- | --- |
| Containers | `app/Dockerfile`: multi-stage build, non-root user, healthcheck, read-only root filesystem |
| Kubernetes | `k8s/`: Kustomize base + overlays, probes, HPA, PodDisruptionBudget, zero-downtime rolling updates, restricted Pod Security, default-deny NetworkPolicies |
| CI/CD | `.github/workflows/`: lint, test with coverage gate, IaC validation, image scan, ephemeral-cluster e2e test, gated production deploy with automatic rollback |
| Infrastructure as code | `infra/terraform/`: EC2, security groups locked to your IP, IMDSv2, encrypted disk, budget alarm |
| Configuration management | `infra/ansible/`: RHEL-family hardening (SSH, sysctl, auditd, SELinux, automatic security patches) and k3s install |
| Observability | `monitoring/`: Prometheus metrics, golden-signal alerts, Grafana dashboard, structured JSON logs |
| Reliability / SRE | `docs/runbook.md`: one runbook entry per alert, rollback procedure, postmortem habit |
| Domain correctness | Idempotent transfers, integer money, deadlock-free row locking. These are the problems core-banking systems care about. |

## Run it

You can stop at any level. Each one works on its own.

### Level 1: Docker Compose (about 5 minutes)

Requires Docker.

```bash
make up      # API, Postgres, Prometheus, Grafana
make load    # 2 minutes of realistic traffic
```

- API docs: http://localhost:8000/docs
- Prometheus: http://localhost:9090 (Status → Rules shows the alerts)
- Grafana: http://localhost:3000 → *CoreBank - Service Overview*

Try the API:

```bash
curl -s -X POST localhost:8000/accounts -H 'Content-Type: application/json' \
  -d '{"owner_name":"Ana","initial_deposit_minor":100000}'
curl -s -X POST localhost:8000/accounts -H 'Content-Type: application/json' \
  -d '{"owner_name":"Ben"}'
# Send the same request twice: the second call returns the original transfer, not a double charge.
for i in 1 2; do
  curl -s -X POST localhost:8000/transfers -H 'Content-Type: application/json' \
    -H 'Idempotency-Key: demo-transfer-0001' \
    -d '{"from_account_id":1,"to_account_id":2,"amount_minor":2500}'; echo
done
```

### Level 2: Kubernetes on your laptop (about 10 minutes)

Requires Docker, [k3d](https://k3d.io) and kubectl.

```bash
make k8s-up     # 2-node cluster, builds the image, deploys, runs a smoke test
kubectl -n corebank get pods,hpa,pdb,networkpolicy
open http://corebank.localhost:8080/docs
make k8s-down
```

Things worth showing in an interview:

```bash
# Zero-downtime rollout: watch new pods become Ready before old ones stop
kubectl -n corebank rollout restart deployment/corebank-api
kubectl -n corebank get pods -w

# Self-healing: delete a pod and watch the Deployment replace it
kubectl -n corebank delete pod -l app.kubernetes.io/name=corebank-api --wait=false
```

### Level 3: AWS free tier (about 20 minutes, and remember to destroy)

Requires an AWS account, the AWS CLI, Terraform ≥ 1.6, Ansible, and an SSH key.

```bash
cp infra/terraform/terraform.tfvars.example infra/terraform/terraform.tfvars   # set admin_cidr to your IP
make infra-apply     # EC2 node + security group + budget alert
make bootstrap       # Ansible: harden the OS, install k3s, fetch kubeconfig

export KUBECONFIG=$PWD/infra/ansible/kubeconfig
PW=$(openssl rand -base64 24)
kubectl create namespace corebank
kubectl -n corebank create secret generic corebank-db \
  --from-literal=POSTGRES_PASSWORD="$PW" \
  --from-literal=DATABASE_URL="postgresql+psycopg://corebank:$PW@postgres:5432/corebank"
kubectl apply -k k8s/overlays/prod

make infra-destroy   # when you're done
```

> **Cost:** a `t3.micro` with 20 GB gp3 storage fits the AWS free tier for new accounts. Check your account's free-tier terms, because they changed for accounts created after July 2025. Public IPv4 addresses may also be billed. Set `budget_alert_email` so AWS emails you before you spend money, and run `make infra-destroy` after each demo.

## CI/CD pipeline

**`ci.yml`** runs on every pull request and every push to `main`:

1. **Lint and test:** ruff, then pytest with an 80% coverage gate.
2. **IaC checks:** hadolint, `terraform validate`, kubeconform against Kubernetes 1.31, `ansible-playbook --syntax-check`.
3. **Build and scan:** Docker build, then Trivy fails the build on fixable HIGH/CRITICAL CVEs. Results go to the GitHub Security tab.
4. **End-to-end test:** create a throwaway kind cluster, deploy, run the load generator, and assert metrics.
5. **Publish** (main only): push to GHCR tagged with the git SHA and `latest`.

**`deploy.yml`** deploys a chosen SHA to the AWS cluster. It runs manually, behind a `production` environment approval. It waits for the rollout, runs a smoke test that checks the running version matches the requested SHA, and **automatically rolls back** if anything fails.

Before you use it, add a `production` environment in repo settings, add the `KUBECONFIG_B64` secret (`base64 -w0 infra/ansible/kubeconfig`), and make the GHCR package public, or add an image pull secret.

## Design decisions (the "why" an interviewer will ask about)

- **Money is an integer number of centavos.** Floats can't represent 0.10 exactly, and rounding errors in a ledger are bugs.
- **Idempotency-Key on transfers.** Networks time out and clients retry. The same key always returns the original result, so a retry never moves money twice. Reusing a key with a different body returns `409`.
- **Rows are locked in ascending id order.** Transfers A→B and B→A running at the same time could otherwise deadlock.
- **Liveness and readiness are different checks.** `/healthz` asks whether the process is alive (restart it if not). `/readyz` asks whether it can reach the database (stop routing traffic if not). Mixing them up causes restart storms during a database outage.
- **One process per container.** Scale with replicas, not workers. This also keeps Prometheus counters accurate.
- **Metrics use route templates (`/accounts/{account_id}`), not raw paths.** Raw paths would create one time series per account and overload Prometheus.
- **Secrets stay out of Git.** The dev overlay uses throwaway credentials. Prod expects the Secret to be created on the cluster. The next step would be Sealed Secrets or External Secrets with AWS Secrets Manager.
- **Security groups only open SSH and the kube-API to your IP.** Only port 80 is public. EC2 requires IMDSv2 and the disk is encrypted.

## Roadmap (good next steps to keep learning)

- [ ] **GitOps:** replace `deploy.yml` with Argo CD watching `k8s/overlays/prod`
- [ ] **Secrets:** External Secrets Operator + AWS Secrets Manager
- [ ] **Migrations:** Alembic, run as a Kubernetes Job before each rollout
- [ ] **TLS:** cert-manager + Let's Encrypt on a real domain
- [ ] **Logs:** Loki + Promtail, so logs and metrics share one Grafana
- [ ] **Policy as code:** Kyverno to block privileged pods and `:latest` images
- [ ] **Supply chain:** sign images with cosign, generate an SBOM, pin actions to commit SHAs
- [ ] **Managed Kubernetes:** a Terraform module for EKS or AKS (cost money, so destroy after use)
- [ ] **Chaos test:** kill the Postgres pod during load and write the postmortem

## Repository layout

```
app/                    FastAPI ledger service, tests, Dockerfile
k8s/base, k8s/overlays  Kustomize manifests (dev = k3d/kind, prod = AWS k3s)
infra/terraform         AWS node, security group, budget
infra/ansible           RHEL hardening + k3s roles
monitoring/             Prometheus config + alerts, Grafana dashboard
scripts/                k3d helpers, load generator
docs/runbook.md         On-call runbook
.github/workflows       CI and deploy pipelines
```

## Before you publish

Replace `YOUR_GITHUB_USER` / `your_github_user` with your GitHub username:

```bash
grep -rl -i 'your_github_user' . --exclude-dir=.git | xargs sed -i 's/YOUR_GITHUB_USER/<you>/g; s/your_github_user/<you-lowercase>/g'
```

Built by **Roberto Santos**, Systems Engineer (IBM Power, IBM i, AIX, RHEL) moving into DevOps.
[LinkedIn](https://linkedin.com/in/roberto-santos1/)
