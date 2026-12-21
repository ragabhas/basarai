SHELL := /bin/bash

.PHONY: build up down logs restart shell health clean dev dev-backend dev-frontend lint test

IMAGE_NAME ?= basarai
CONTAINER_NAME ?= basarai-app
APP_PORT ?= 3001
# Optional root CA for TLS-inspecting proxies, passed to docker build as a secret.
EXTRA_CA_CERT ?= $(wildcard certs/extra-ca.pem)
comma := ,

# Docker
build:
	@source frontend/.env.local 2>/dev/null || true; \
	[ -n "$${NEXT_PUBLIC_SUPABASE_URL}" ] || { echo "ERROR: NEXT_PUBLIC_SUPABASE_URL not set (check frontend/.env.local or shell env)"; exit 1; }; \
	[ -n "$${NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY}" ] || { echo "ERROR: NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY not set (check frontend/.env.local or shell env)"; exit 1; }; \
	docker build \
		--build-arg NEXT_PUBLIC_SUPABASE_URL=$${NEXT_PUBLIC_SUPABASE_URL} \
		--build-arg NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=$${NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY} \
		$(if $(EXTRA_CA_CERT),--secret id=extra_ca$(comma)src=$(EXTRA_CA_CERT)) \
		-t $(IMAGE_NAME):latest .

# The image never ships EXTRA_CA_CERT. When it is set, the container also needs
# it at run time: Next.js middleware and FastAPI call Clerk and Supabase over
# HTTPS, and through the proxy every such call fails certificate checks (every
# request then looks signed out). Mount the image's own root bundle plus the
# extra CA, and point Node and Python at it.
RUNTIME_CA_BUNDLE := certs/runtime-ca-bundle.pem
CA_MOUNT := /etc/basarai/ca-bundle.pem

up: build
	@set -e; \
	ca_args=""; \
	if [ -n "$(EXTRA_CA_CERT)" ]; then \
		MSYS_NO_PATHCONV=1 docker run --rm --entrypoint cat $(IMAGE_NAME):latest /etc/ssl/certs/ca-certificates.crt > $(RUNTIME_CA_BUNDLE); \
		cat "$(EXTRA_CA_CERT)" >> $(RUNTIME_CA_BUNDLE); \
		host_bundle="$$(cd certs && (pwd -W 2>/dev/null || pwd))/$$(basename $(RUNTIME_CA_BUNDLE))"; \
		ca_args="-v $$host_bundle:$(CA_MOUNT):ro -e NODE_EXTRA_CA_CERTS=$(CA_MOUNT) -e SSL_CERT_FILE=$(CA_MOUNT) -e REQUESTS_CA_BUNDLE=$(CA_MOUNT)"; \
	fi; \
	MSYS_NO_PATHCONV=1 docker run -d \
		--name $(CONTAINER_NAME) \
		-p $(APP_PORT):3000 \
		--env-file backend/.env \
		$$ca_args \
		$(IMAGE_NAME):latest

down:
	-docker rm -f $(CONTAINER_NAME) 2>/dev/null || true

logs:
	docker logs -f $(CONTAINER_NAME)

restart: down up

shell:
	docker exec -it $(CONTAINER_NAME) bash

health:
	@docker inspect --format='{{.State.Health.Status}}' $(CONTAINER_NAME) 2>/dev/null || echo "Container not running"

clean:
	-docker rm -f $(CONTAINER_NAME) 2>/dev/null || true
	-docker rmi $(IMAGE_NAME):latest 2>/dev/null

# Local development (no Docker)
dev-backend:
	cd backend && source venv/bin/activate && uvicorn app.main:app --reload --host 127.0.0.1 --port 8000

dev-frontend:
	cd frontend && npm run dev

dev:
	@echo "Run in two terminals:"
	@echo "  make dev-backend"
	@echo "  make dev-frontend"

# Quality
lint:
	cd backend && ruff check .
	cd frontend && npm run lint

test:
	cd backend && pytest
