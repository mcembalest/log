#!/bin/bash
# Run from a clean copy. Keep test state separate from any installed Log.
# Usage: bash scripts/check-public.sh [all|docs-web|node-tests|bun-tests|docs-prose|docs-data|docs-diagram-asset]
#        bash scripts/check-public.sh auto [base] [head]
# docs-prose, docs-data and docs-diagram-asset cover only the diffs scripts/change-scope.ts gives those names. `auto` asks it
# about the committed diff (default origin/main to HEAD), runs what the diff needs and prints a landing receipt.
set -eu
cd "$(dirname "$0")/.."
mode="${1:-all}"
state=$(mktemp -d)
trap 'rm -rf "$state"' EXIT
export LOG_HOME="$state"

# Docs use the web lockfile's stable TypeScript API even on the prose-only path.
prepare_docs() {
	if [ ! -f web/node_modules/typescript/lib/typescript.js ] || [ ! -f web/node_modules/@types/react/index.d.ts ]; then
		(cd web && bun install --frozen-lockfile --ignore-scripts)
	fi
}

run_docs_web() {
	prepare_docs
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
	# CI sets NODE_TEST_SHARD (1/2, 2/2) to split the suites across runners; unset runs them all.
	node --test --test-concurrency=2 ${NODE_TEST_SHARD:+"--test-shard=$NODE_TEST_SHARD"} "${node_suites[@]}"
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

run_all() {
	prepare_docs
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
}

run_docs_prose() {
	prepare_docs
	bun run docs:check
	bun run test:inventory
	bun test scripts/docs/
}

# The docs data modules: docs:check also holds them to data only and type-checks them. The classifier's policy tests
# run too, since its allowlist names those files.
run_docs_data() {
	run_docs_prose
	node --test --test-name-pattern='^change scope policy' scripts/change-scope.test.ts
}

# The app imports the headline SVG, so build it too.
run_docs_diagram_asset() {
	run_docs_prose
	(cd web && bun install --frozen-lockfile --ignore-scripts && bun run build)
}

run_auto() {
	local base head scope reason files started=$SECONDS
	# An unknown ref goes through as it is, and the classifier answers full.
	base=$(git rev-parse --verify --quiet "${1:-origin/main}^{commit}") || base="${1:-origin/main}"
	head=$(git rev-parse --verify --quiet "${2:-HEAD}^{commit}") || head="${2:-HEAD}"
	GITHUB_OUTPUT="$state/scope" bun scripts/change-scope.ts --base "$base" --head "$head" --clean --github-output
	scope=$(sed -n 's/^mode=//p' "$state/scope")
	reason=$(sed -n 's/^reason=//p' "$state/scope")
	files=$(sed -n 's/^files=//p' "$state/scope")
	case "$scope" in
		docs-prose) run_docs_prose ;;
		docs-data) run_docs_data ;;
		docs-diagram-asset) run_docs_diagram_asset ;;
		*) scope=full; run_all ;;
	esac
	echo "Landing receipt: result=ok scope=$scope files=$files seconds=$((SECONDS - started))"
	echo "  base=$base"
	echo "  head=$head"
	echo "  reason=$reason"
}

case "$mode" in
	all)
		run_all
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
	docs-prose)
		run_docs_prose
		;;
	docs-data)
		run_docs_data
		;;
	docs-diagram-asset)
		run_docs_diagram_asset
		;;
	auto)
		run_auto "${2:-}" "${3:-}"
		;;
	*)
		echo "Unknown check mode: $mode (expected all|docs-web|node-tests|bun-tests|docs-prose|docs-data|docs-diagram-asset|auto)" >&2
		exit 2
		;;
esac
