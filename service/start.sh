#!/bin/bash
# Start pygeoapi on the port the host provides ($PORT on Render, Koyeb, Cloud Run, ...).
# Synchronous workers: each FLake run is CPU-bound, so cooperative gevent workers would stall.
# One worker (~230 MB) fits a 512 MB free instance; set WSGI_WORKERS=2 on hosts with 2+ vCPU and 1 GB+.
export CONTAINER_PORT="${PORT:-${CONTAINER_PORT:-8080}}"
export WSGI_WORKERS="${WSGI_WORKERS:-1}"
export WSGI_WORKER_CLASS="${WSGI_WORKER_CLASS:-sync}"
export WSGI_WORKER_TIMEOUT="${WSGI_WORKER_TIMEOUT:-300}"
export PYGEOAPI_SERVER_URL="${PYGEOAPI_SERVER_URL:-http://localhost:${CONTAINER_PORT}}"
exec /entrypoint.sh run
