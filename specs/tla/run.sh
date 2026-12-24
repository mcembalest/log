#!/bin/bash
# The Workers TLA+ models: when everystate is installed (/opt/homebrew/bin/everystate on the Mac, or $EVERYSTATE),
# model-check every spec in specs/tla/: the fixed models must pass, the buggy ones must reproduce their counterexample.
# Elsewhere it says so and exits 0.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)

ES=${EVERYSTATE:-/opt/homebrew/bin/everystate}
if [ -x "$ES" ]; then
  echo "=== everystate TLA+ model checks ==="
  S=$HERE
  fails=0
  total=0
  expect() { # expect NAME WANT_EXIT SPEC CFG
    local name=$1 want=$2 spec=$3 cfg=$4 rc=0
    total=$((total + 1))
    "$ES" -json -config "$S/$cfg" "$S/$spec" >/dev/null 2>&1 || rc=$?
    if [ "$rc" = "$want" ]; then
      echo "ok   $name (exit=$rc)"
    else
      echo "FAIL $name (got exit=$rc, want $want)"
      fails=$((fails + 1))
    fi
  }
  # Fixed models must pass (exit 0)
  expect "LandLock fixed" 0 LandLock.tla LandLock_DataFixed.cfg
  expect "TodoLifecycle" 0 TodoLifecycle.tla TodoLifecycle.cfg
  expect "MailDelivery fixed" 0 MailDelivery.tla MailDelivery_Fixed.cfg
  # Buggy models must reproduce their counterexamples (12=invariant, 13=liveness)
  expect "LandLock bug (withDataLock ENOENT)" 12 LandLock.tla LandLock_DataNoStale.cfg
  expect "LandLock bug (withLock stale break)" 12 LandLock.tla LandLock_WorktreeStale.cfg
  expect "TodoLifecycle without sweepGates (gate never leaves view)" 13 TodoLifecycle.tla TodoLifecycle_NoSweep.cfg
  expect "MailDelivery bug (take before submit loses mail)" 12 MailDelivery.tla MailDelivery_Buggy.cfg
  # Trace check: every todo's recorded history in log.sqlite is a behaviour of TodoLifecycle (todo-trace.ts).
  BUN=${BUN:-$(command -v bun || echo "$HOME/.bun/bin/bun")}
  trace_note="todo trace skipped"
  if [ -f "${LOG_DB:-$HOME/.log/log.sqlite}" ] && [ -x "$BUN" ]; then
    if out=$("$BUN" "$S/todo-trace.ts" 2>&1); then echo "ok   TodoLifecycle trace: ${out#todo trace check: }" | head -1; trace_note="todo trace ok"
    else echo "FAIL TodoLifecycle trace:"; echo "$out" | head -12; fails=$((fails + 1)); fi
  fi
  [ "$fails" -eq 0 ] || exit 1
  echo "PASS (everystate ${total}/${total}, ${trace_note})"
else
  echo "skip everystate (not installed at $ES)"
fi
