#!/bin/sh
# Standalone, Log-independent release recovery (no Log HTTP API, no Bun/Node, no git).
# Switches $LOG_HOME/live atomically back to $LOG_HOME/live-prev (or an explicit release id/path),
# restarts the server, checks restart exit status, and verifies /api/health + frontend/runtime assets.
#
# Usage:
#   sh scripts/recover.sh [--force] [RELEASE_ID_OR_PATH]
set -eu

FORCE=0
if [ "${1:-}" = "--force" ]; then
  FORCE=1
  shift
fi

HOME_DIR="${LOG_HOME:-${REXCEL_HOME:-$HOME/.log-server}}"
LIVE="$HOME_DIR/live"
PREV="$HOME_DIR/live-prev"
RELEASES="$HOME_DIR/releases"
LOCK_DIR="$HOME_DIR/deploy.lock"
LOG_FILE="$HOME_DIR/live-deploy.log"
TIMEOUT_S="${LOG_RECOVER_TIMEOUT_S:-45}"

say() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" >> "$LOG_FILE" 2>/dev/null || true
  printf 'recover: %s\n' "$1" >&2
}

die() {
  say "FAILED: $1"
  exit 1
}

# Extract a JSON string value for a unique key without jq/node/bun.
json_str() {
  sed -n 's/.*"'"$2"'"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$1" | head -n 1
}

# Resolve target release directory.
ARG="${1:-}"
if [ -n "$ARG" ]; then
  if [ -d "$ARG" ]; then
    TARGET=$(cd "$ARG" && pwd -P)
  elif [ -d "$RELEASES/$ARG" ]; then
    TARGET=$(cd "$RELEASES/$ARG" && pwd -P)
  else
    die "target release not found: $ARG"
  fi
else
  [ -L "$PREV" ] || [ -d "$PREV" ] || die "no prior release symlink at $PREV"
  TARGET=$(cd "$PREV" && pwd -P)
fi

# Validate the target is a complete immutable release before touching $LIVE.
MANIFEST="$TARGET/release.json"
[ -f "$TARGET/log.ts" ] || die "incomplete release $TARGET: missing log.ts"
[ -f "$MANIFEST" ] || die "incomplete release $TARGET: missing release.json"
REL_ID=$(json_str "$MANIFEST" "releaseId")
REL_SHA=$(json_str "$MANIFEST" "sha")
REL_INST_SHA=$(json_str "$MANIFEST" "instanceSha")
CLIENT_BUILD=$(json_str "$MANIFEST" "buildId")
RUNTIME_PROBE=$(json_str "$MANIFEST" "runtimeProbe")
[ -n "$REL_ID" ] || die "release.json missing releaseId"
[ -n "$REL_SHA" ] || die "release.json missing sha"
[ -n "$CLIENT_BUILD" ] || die "release.json missing client buildId"
[ -n "$RUNTIME_PROBE" ] || RUNTIME_PROBE="ui.js"
[ -f "$TARGET/web/dist/index.html" ] || die "incomplete release $TARGET: missing web/dist/index.html"
grep -Fq "$CLIENT_BUILD" "$TARGET/web/dist/index.html" || die "incomplete release $TARGET: index.html does not reference $CLIENT_BUILD"
[ -f "$TARGET/web/dist/assets/$CLIENT_BUILD" ] || die "incomplete release $TARGET: missing web/dist/assets/$CLIENT_BUILD"
[ -f "$TARGET/web/dist-runtime/$RUNTIME_PROBE" ] || die "incomplete release $TARGET: missing web/dist-runtime/$RUNTIME_PROBE"

# Serialize with deploy.lock (reclaim if owner PID is dead, or bypass with --force).
LOCK_OWNED=0
cleanup() {
  [ "$LOCK_OWNED" = 1 ] && rm -rf "$LOCK_DIR" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  OWNER_PID=""
  if [ -f "$LOCK_DIR/owner.json" ]; then
    OWNER_PID=$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$LOCK_DIR/owner.json" | head -n 1)
  fi
  if [ "$FORCE" = 1 ]; then
    rm -rf "$LOCK_DIR"
    mkdir "$LOCK_DIR" || die "could not take $LOCK_DIR with --force"
  elif [ -n "$OWNER_PID" ] && ! kill -0 "$OWNER_PID" 2>/dev/null; then
    rm -rf "$LOCK_DIR"
    mkdir "$LOCK_DIR" || die "could not reclaim stale $LOCK_DIR"
  else
    die "promotion lock held at $LOCK_DIR (pid ${OWNER_PID:-unknown}); pass --force to override"
  fi
fi
LOCK_OWNED=1
printf '{"pid":%s,"releaseId":"%s","sha":"%s","mode":"recover"}\n' "$$" "$REL_ID" "$REL_SHA" > "$LOCK_DIR/owner.json"

# Same read-only compatibility gate as deploy.ts. --force only applies to the lock.
if [ ! -f "$TARGET/server/define-log.ts" ] || [ ! -f "$TARGET/server/config-ir.ts" ]; then
  case "${LOG_CONFIG:-}" in
    *.ts|*.mts|*.cts|*.js|*.mjs|*.cjs) die "Legacy target cannot use the script selected by LOG_CONFIG. Choose a ConfigIR release." ;;
    "") if [ -e "$HOME_DIR/log.config.ts" ] && [ -e "$HOME_DIR/config.json" ]; then
          die "Legacy target would replay config.json over live settings. Choose a ConfigIR release or back up and set aside the legacy JSON first."
        fi ;;
  esac
fi

# Atomically switch $LIVE symlink to $TARGET (never dereference existing symlink).
if [ -d "$LIVE" ] && [ ! -L "$LIVE" ]; then
  mv "$LIVE" "$LIVE.legacy.$$" || die "could not move legacy directory $LIVE aside"
fi
TMP_LINK="$HOME_DIR/.live.recover.$$"
rm -f "$TMP_LINK"
ln -s "$TARGET" "$TMP_LINK"
if [ -L "$LIVE" ] || [ -e "$LIVE" ]; then
  mv -h -f "$TMP_LINK" "$LIVE" 2>/dev/null || mv -T -f "$TMP_LINK" "$LIVE" || { rm -f "$TMP_LINK"; die "atomic symlink swap failed"; }
else
  mv "$TMP_LINK" "$LIVE" || { rm -f "$TMP_LINK"; die "symlink placement failed"; }
fi

# Resolve port (REXCEL_PORT -> config.json system.port -> 4747).
PORT="${REXCEL_PORT:-}"
if [ -z "$PORT" ] && [ -f "$HOME_DIR/config.json" ]; then
  PORT=$(sed -n 's/.*"system\.port"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$HOME_DIR/config.json" | head -n 1)
fi
[ -n "$PORT" ] || PORT=4747

# Restart server and REQUIRE exit status 0.
if [ -n "${LOG_RESTART_CMD:-}" ]; then
  sh -c "$LOG_RESTART_CMD" || die "restart command failed (exit $?)"
else
  INST_DIR="${LOG_INSTANCE:-$HOME_DIR/instance}"
  PREFIX=""
  for pf in "$TARGET/instance/profile.json" "$INST_DIR/profile.json"; do
    if [ -f "$pf" ]; then
      PREFIX=$(json_str "$pf" "launchPrefix")
      [ -n "$PREFIX" ] && break
    fi
  done
  [ -n "$PREFIX" ] || PREFIX="local.log."
  AGENT="gui/$(id -u)/${PREFIX}log.server"
  launchctl kickstart -k "$AGENT" || die "launchctl kickstart failed for $AGENT"
fi

# Verify /api/health reports this exact recovered release + frontend/runtime assets serve 200.
BASE="http://127.0.0.1:$PORT"
DEADLINE=$(( $(date +%s) + TIMEOUT_S ))
OK=0
while [ "$(date +%s)" -le "$DEADLINE" ]; do
  BODY=$(curl -sS --max-time 3 -w '\n%{http_code}' "$BASE/api/health" 2>/dev/null || true)
  CODE=$(printf '%s\n' "$BODY" | tail -n 1)
  JSON=$(printf '%s\n' "$BODY" | sed '$d')
  INST_OK=1
  if [ -n "$REL_INST_SHA" ] && ! printf '%s' "$JSON" | grep -Fq "\"instanceSha\":\"$REL_INST_SHA\""; then
    INST_OK=0
  fi
  if [ "$CODE" = "200" ] \
    && [ "$INST_OK" = "1" ] \
    && printf '%s' "$JSON" | grep -Fq '"ok":true' \
    && printf '%s' "$JSON" | grep -Fq "\"id\":\"$REL_ID\"" \
    && printf '%s' "$JSON" | grep -Fq "\"sha\":\"$REL_SHA\"" \
    && printf '%s' "$JSON" | grep -Fq "\"clientBuild\":\"$CLIENT_BUILD\""; then
    HTML=$(curl -sS --max-time 3 -w '\n%{http_code}' "$BASE/" 2>/dev/null || true)
    HTML_CODE=$(printf '%s\n' "$HTML" | tail -n 1)
    ASSET_CODE=$(curl -sS -o /dev/null --max-time 3 -w '%{http_code}' "$BASE/assets/$CLIENT_BUILD" 2>/dev/null || true)
    RT_CODE=$(curl -sS -o /dev/null --max-time 3 -w '%{http_code}' "$BASE/artifact-runtime/$RUNTIME_PROBE" 2>/dev/null || true)
    if [ "$HTML_CODE" = "200" ] \
      && printf '%s' "$HTML" | grep -Fq "$CLIENT_BUILD" \
      && [ "$ASSET_CODE" = "200" ] \
      && [ "$RT_CODE" = "200" ]; then
      OK=1
      break
    fi
  fi
  sleep 0.25
done

[ "$OK" = 1 ] || die "recovered release $REL_ID did not pass health/asset verification at $BASE within ${TIMEOUT_S}s"

printf '%s\n' "$REL_SHA" > "$HOME_DIR/live-good"
printf '%s\n' "$REL_ID" > "$HOME_DIR/live-good-release"
say "recovered complete release $REL_ID ($(printf '%s' "$REL_SHA" | cut -c1-7)) at $BASE"
exit 0
