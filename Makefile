.DEFAULT_GOAL := help
SHELL := /bin/bash
TF := infra/terraform
ANS := infra/ansible

help: ## Show available commands
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

# ---- Application -------------------------------------------------------------
venv: ## Create a local virtualenv with dev dependencies
	python3 -m venv .venv && .venv/bin/pip install -r app/requirements-dev.txt

lint: ## Lint and format-check the API
	cd app && ../.venv/bin/ruff check . && ../.venv/bin/ruff format --check .

test: ## Run unit tests with coverage
	cd app && ../.venv/bin/pytest --cov=corebank --cov-report=term-missing

run: ## Run the API locally on SQLite (http://localhost:8000/docs)
	cd app && ../.venv/bin/uvicorn corebank.main:app --reload

# ---- Local stack (Docker Compose) ---------------------------------------------
up: ## Start API + Postgres + Prometheus + Grafana
	docker compose up -d --build
	@echo "API: http://localhost:8000/docs  Prometheus: http://localhost:9090  Grafana: http://localhost:3000"

load: ## Generate 2 minutes of traffic against the local API
	python3 scripts/loadgen.py --url http://localhost:8000 --seconds 120

down: ## Stop the local stack (keeps the database volume)
	docker compose down

# ---- Local Kubernetes (k3d) ---------------------------------------------------
k8s-up: ## Create a k3d cluster and deploy the dev overlay
	./scripts/k3d-up.sh

k8s-down: ## Delete the k3d cluster
	./scripts/k3d-down.sh

# ---- Cloud (AWS free tier) ----------------------------------------------------
infra-plan: ## Terraform plan
	cd $(TF) && terraform init -input=false && terraform plan

infra-apply: ## Create the EC2 node
	cd $(TF) && terraform apply

bootstrap: ## Harden the node and install k3s with Ansible
	cd $(ANS) && ansible-galaxy collection install -r requirements.yml && ansible-playbook site.yml

infra-destroy: ## Delete every AWS resource (do this when you're done demoing)
	cd $(TF) && terraform destroy

.PHONY: help venv lint test run up load down k8s-up k8s-down infra-plan infra-apply bootstrap infra-destroy
