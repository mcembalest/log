#!/bin/bash
# Run from a clean copy. Keep test state separate from any installed Log.
# Usage: bash scripts/check-public.sh [all|docs-web|node-tests|bun-tests]
set -eu
cd "$(dirname "$0")/.."
mode="${1:-all}"
state=$(mktemp -d)
trap 'rm -rf "$state"' EXIT
export LOG_HOME="$state"

run_docs_web() {
	bun run docs:check
	bun run test:inventory
	bun install --frozen-lockfile --ignore-scripts
	(cd web && bun install --frozen-lockfile --ignore-scripts)
	bun run check
	web_suites=()
	while IFS= read -r f; do
		[ -n "$f" ] && web_suites+=("$f")
	done < <(bun scripts/test-inventory.ts --list web)
	(cd web && bun test "${web_suites[@]}")
	(cd web && bun run build)
	python3 scripts/check-startup.py
}

run_node_tests() {
	bun run test:inventory
	bun install --frozen-lockfile --ignore-scripts
	(cd web && bun install --frozen-lockfile --ignore-scripts)
	node_suites=()
	while IFS= read -r f; do
		[ -n "$f" ] && node_suites+=("$f")
	done < <(bun scripts/test-inventory.ts --list node)
	node --test --test-concurrency=2 "${node_suites[@]}"
}

run_bun_tests() {
	bun run test:inventory
	bun install --frozen-lockfile --ignore-scripts
	(cd web && bun install --frozen-lockfile --ignore-scripts)
	bun_suites=()
	while IFS= read -r f; do
		[ -n "$f" ] && bun_suites+=("$f")
	done < <(bun scripts/test-inventory.ts --list bun)
	bun test "${bun_suites[@]}"
}

case "$mode" in
	all)
		bun run docs:check
		bun run test:inventory
		bun install --frozen-lockfile --ignore-scripts
		(cd web && bun install --frozen-lockfile --ignore-scripts)
		bun run check
		node_suites=()
		while IFS= read -r f; do
			[ -n "$f" ] && node_suites+=("$f")
		done < <(bun scripts/test-inventory.ts --list node)
		node --test --test-concurrency=2 "${node_suites[@]}"
		bun_suites=()
		while IFS= read -r f; do
			[ -n "$f" ] && bun_suites+=("$f")
		done < <(bun scripts/test-inventory.ts --list bun)
		bun test "${bun_suites[@]}"
		web_suites=()
		while IFS= read -r f; do
			[ -n "$f" ] && web_suites+=("$f")
		done < <(bun scripts/test-inventory.ts --list web)
		(cd web && bun test "${web_suites[@]}")
		(cd web && bun run build)
		python3 scripts/check-startup.py
		;;
	docs-web)
		run_docs_web
		;;
	node-tests)
		run_node_tests
		;;
	bun-tests)
		run_bun_tests
		;;
	*)
		echo "Unknown check mode: $mode (expected all|docs-web|node-tests|bun-tests)" >&2
		exit 2
		;;
esac
