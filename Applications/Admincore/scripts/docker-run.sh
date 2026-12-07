#!/bin/bash
# {start|stop|restart|pull|status|logs} [services...] — runs this stack from GHCR images built in CI.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
export PRODUCT_STACK_LEGACY_PROJECT="zolexora-platform-admin"
exec bash "$REPO_ROOT/CmdHelper/docker/product-stack.sh" "$REPO_ROOT/Applications/Admincore" "$@"
