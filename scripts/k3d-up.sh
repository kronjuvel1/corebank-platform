#!/usr/bin/env bash
# Create a local 2-node Kubernetes cluster with k3d, build the image, and deploy the dev overlay.
# Requires: docker, k3d, kubectl.
set -euo pipefail

CLUSTER="${CLUSTER:-corebank}"
IMAGE="corebank-api:dev"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

for bin in docker k3d kubectl; do
  command -v "$bin" >/dev/null || { echo "missing dependency: $bin" >&2; exit 1; }
done

if ! k3d cluster list "$CLUSTER" >/dev/null 2>&1; then
  echo ">> creating k3d cluster '$CLUSTER'"
  # Port 8080 on your machine -> Traefik ingress inside the cluster.
  k3d cluster create "$CLUSTER" --agents 1 -p "8080:80@loadbalancer" --wait
fi

echo ">> building $IMAGE"
docker build -t "$IMAGE" --build-arg APP_VERSION=dev "$ROOT/app"

echo ">> importing image into the cluster (no registry needed)"
k3d image import "$IMAGE" -c "$CLUSTER"

echo ">> deploying"
kubectl apply -k "$ROOT/k8s/overlays/dev"
kubectl -n corebank rollout status statefulset/postgres --timeout=180s
kubectl -n corebank rollout status deployment/corebank-api --timeout=180s

echo ">> smoke test"
for i in $(seq 1 30); do
  if curl -fsS -H "Host: corebank.localhost" http://localhost:8080/readyz; then
    echo
    echo "CoreBank is up: http://corebank.localhost:8080/docs"
    exit 0
  fi
  sleep 2
done
echo "smoke test failed" >&2
kubectl -n corebank get pods -o wide
exit 1
