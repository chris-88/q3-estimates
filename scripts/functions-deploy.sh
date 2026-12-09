#!/usr/bin/env bash
# Deploys supabase/functions to the self-hosted q3-estimates stack and restarts its functions
# container. The repo is the source of truth; the stack's copies (ignored by the infra repo,
# except the stack-owned `main` router) are overwritten.
#
#   scripts/functions-deploy.sh            # STACK_DIR defaults to ~/code/infra/stacks/q3-estimates
set -euo pipefail
cd "$(dirname "$0")/.."

STACK_DIR="${STACK_DIR:-$HOME/code/infra/stacks/q3-estimates}"
DEST="$STACK_DIR/volumes/functions"
# Add each function's directory name here as it is built (supabase/functions/<name>/index.ts).
FUNCTIONS=(process publish revoke public-estimate public-estimate-view cleanup checkout stripe-webhook house-status enquiry-prefill link public-estimate-respond quote-publish public-quote public-quote-respond public-estimate-choose public-quote-email)

[[ -d "$DEST/main" ]] || { echo "no functions volume at $DEST"; exit 1; }

# Type-check the Deno entry points before anything is copied.
if ((${#FUNCTIONS[@]})); then
  (cd supabase/functions && deno check --config deno.jsonc "${FUNCTIONS[@]/%//index.ts}")
fi

# _shared is the functions' own code; _lib holds symlinks to src/lib/pricing and
# src/lib/estimate (the same files the app imports), copied here as real files (-L).
for dir in _shared _lib "${FUNCTIONS[@]}"; do
  rm -rf "${DEST:?}/$dir"
  command cp -rL "supabase/functions/$dir" "$DEST/$dir"
done
rm -rf "$DEST/_shared/testing"
find "$DEST/_shared" "$DEST/_lib" -name '*.test.ts' -delete
command cp -f supabase/functions/deno.jsonc "$DEST/deno.jsonc"

sudo docker restart q3-estimates-edge-functions >/dev/null
for _ in $(seq 1 30); do
  status="$(sudo docker inspect -f '{{.State.Health.Status}}' q3-estimates-edge-functions)"
  [[ "$status" == healthy ]] && break
  sleep 1
done
echo "deployed ${FUNCTIONS[*]} to $DEST (container: $status)"
