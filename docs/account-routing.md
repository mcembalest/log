# Account-aware routing

The planner in `harness/account-routing.ts` reads no credentials and makes no network calls. Usage reports its decisions and automatic recovery checks them before switching.

## The six axes

| Axis | Registry entry | Key fields |
| --- | --- | --- |
| Account / principal | `AccountEntry` | `accountId`, `principal`, `orgBoundary` (`work` / `personal` / `local` / …), `kind?` (`org` / `individual` / `host`; defaults from the boundary), `anthropicAccount?` |
| Entitlement / payer | `PayerEntry` | `payerId`, `accountId`, `billingClass`, `provider`, `authSlot`, `entitlement { status, apiAccess }`, `harnesses?`, `allowedDomains?`, `quotaKey?`, `healthKey?` |
| Model | `ModelEntry` | `modelId`, `modelRef: ModelRef`, `access` (`api` / `native_plan` / `bundle_app` / `local`), `capabilities`, `alias?` / `workerId?` |
| Harness | `ModelEntry.harness` | `pi` / `claude-code` / `codex` / `agy` / `local` / … |
| Compute host | `HostEntry` | `hostId`, `locality` (`local` / `contained` / `remote_rex` / `cloud`), `capabilities?`, `maxConcurrency?`, `minFreeMemMiB?` / `minFreeDiskMiB?`, `allowedBoundaries?` |
| Data domain / goal | `DomainPolicy` | `domainId`, `orgBoundary`, `sensitivity`, `allowedAccounts`, `allowedPayers`, `defaultPayers?` (per provider), `allowPaidFallback`, `requiredCapabilities?`, `crossBoundaryAuthorized?`, `preferredRoutes?`, `billingPreference?`, `localityPreference?`, `requireKnownCapacity?`, `requireKnownQuota?`, `requireVerifiedEntitlement?` |

A `RouteEntry` binds one model to one payer on a list of allowed hosts. The planner chooses among route × host
candidates. The registry is `version: 2`.

`authSlot` is the **name** of an existing credential slot, never the secret itself. Examples: a pi `auth.json`
provider id such as `anthropic`, `anthropic-personal`, `google` or `local`; a worker account such as
`claude-code:ap` or `gemini-worker:personal`; or an agy plan such as `agy:pro`. The validator rejects any slot
value that looks like a raw key or token.

## Billing classes and entitlement

| `billingClass` | Meaning | Usage label |
| --- | --- | --- |
| `free_tier` | Opportunistic free allowance; no spend, no guarantee | `free_tier` |
| `bundled_subscription` | A consumer bundle. **Never implies API or frontier-model access.** | `bundled_plan` |
| `native_subscription` | The provider's own plan, used through a harness that plan supports | `native_plan` |
| `api_credits` | Prepaid or included API credits; the balance is unknown unless verified | `api_credits` |
| `paid_overage` | Out-of-pocket metered spend | `paid_overage` |
| `free_local` | A model on owned hardware | `local` |

Model `access` says what the payer must cover:

- `api` covers frontier models reached through a provider API: NeonApi direct, and Neon even through the agy CLI.
- `native_plan` covers Claude or GPT through pi on a plan sign-in, and Claude Code workers.
- `bundle_app` covers a bundle's own app features.
- `local` covers local models and needs nothing from the payer.

Entitlement has a provenance, `entitlement.status`: `declared` (self-reported in the registry), `verified`
(observed, passed in as `runtime.entitlements`) or `unknown`. Nothing infers it.

Rules, applied per candidate:

1. A `bundled_subscription` payer serves only `bundle_app` (and `local`) models; anything else is rejected with
   `bundled_no_api_entitlement`. The validator rejects a bundle that claims `apiAccess: true` (`bundled_api_claim`), and
   `effectiveEntitlement` forces `apiAccess: false` for bundles even when runtime observations say otherwise. An old
   comment saying a pro bundle includes a frontier API model is not evidence.
2. `api` models need `apiAccess: true` (otherwise `no_api_entitlement`).
3. `unknown` entitlement never routes (`entitlement_unknown`).
4. `declared` entitlement may fund the **primary** payer only. Any other payer (a fallback) needs `verified`
   (otherwise `entitlement_unverified`). `requireVerifiedEntitlement` demands `verified` even for the primary.
5. `paid_overage` needs either the request to name that payer or `domain.allowPaidFallback`. It is never chosen
   silently, not even as the primary. `allowPaidFallbackOverride` can only tighten this.
6. A verified `api_credits` balance at or below zero rejects with `credit_balance_exhausted`.

## Per-provider accounts and payer roles

- `providerAccountsForSelection("thread", account)` returns `{ anthropic: account }` only. `threads.account=personal`
  moves the Anthropic slot and **never** makes the personal account pay for another provider's key, so NeonApi stays on
  the payer the registry binds for Google. `providerAccountsForSelection("worker", account)` selects both the
  Claude Code and Gemini worker accounts. The result goes into `RouteRequest.providerAccounts`; candidates of a
  listed provider on a different account are rejected with `provider_account_mismatch`.
- `PayerEntry.harnesses` keeps thread credentials (pi slots) apart from worker credentials (Claude Code sign-ins):
  `payer_harness_mismatch`.
- `role` (`thread` / `worker`; inferred from `worker` in `requiredCapabilities`) decides whether the plan reports
  `funding.effectiveThreadPayer` or `funding.effectiveWorkerPayer`.
- Payers of `org` accounts must list `allowedDomains` (`org_payer_without_approved_domains`) and may serve only those
  domains (`payer_domain_restricted`).

## Policy invariants (validator)

`validateRoutingRegistry(registry)` returns `{ ok, errors: { code, path, message }[] }`, sorted by path, then code.
It is pure and deterministic. Codes:

- Structure: `invalid_version`, `missing_id`, `duplicate_id`, `dangling_reference`, `empty_route_hosts`,
  `invalid_billing_class`, `invalid_entitlement`, `invalid_model_access`, `invalid_locality`, `invalid_concurrency`,
  `provider_mismatch`, `payer_harness_mismatch`.
- Credentials: `missing_auth_slot`, `secret_like_auth_slot`, `bundled_api_claim`.
- Boundaries: `cross_boundary_leak`, `payer_domain_mismatch`, `org_payer_without_approved_domains`,
  `host_boundary_leak`, `default_payer_mismatch` (a per-provider default must be an allowed payer of that provider).
- Billing: `paid_fallback_without_paid_payer`, `paid_only_without_paid_consent`.

The planner re-checks boundaries per candidate (`cross_boundary`, `account_not_allowed`, `payer_not_allowed`,
`payer_domain_restricted`, `host_boundary`). If a request names a payer the domain doesn't authorize, the whole plan
blocks with `requested_payer_not_authorized`; it is never quietly re-routed.

## Dry-run contract

```ts
planRoute(registry, request: RouteRequest, runtime?: RuntimeState): RoutePlan
```

- `RouteRequest`: `domainId`, `role?`, `requiredCapabilities?`, `requestedPayer?`, `requestedModel?`,
  `requestedHost?`, `providerAccounts?`, `allowPaidFallbackOverride?`, `fallbackHop?`.
  - An explicit `requestedPayer` is strict: every other payer is rejected with `requested_payer_mismatch`.
- `RuntimeState` (every field optional): `now`, `health` (failover.ts `ProviderHealthEntry` map), `failover.cooldownMs`,
  `hosts` (`HostCapacity` by hostId), `inFlight`, `quotas` (`QuotaPressureEntry` map), `entitlements`
  (verified observations by payerId), `creditBalances` (observations by payerId; unverified ones count as unknown),
  `requireKnownCapacity`, `requireKnownQuota`.
- Unknown means unknown. A missing snapshot gives `capacityState` / `quotaState` / `healthState: "unknown"`, and an
  unverified balance gives `creditBalance: { status: "unknown" }`. Unknown candidates rank below known ones; strict
  modes reject them (`capacity_unknown`, `quota_unknown`). A tripped provider with no `now` to expire its cooldown
  stays tripped.
- How the requested payer is found. First the planner picks the **primary**: the best candidate under static policy
  alone, ignoring live state. Its payer becomes `requestedPayer` (`requestedPayerSource: "policy_primary"`), unless the
  request named a payer (`"request"`) or is a failover hop (`"fallback_hop"`, no primary). Default payers are
  resolved per provider and harness (`defaultPayers`, else the first allowed payer of that provider usable through
  the model's harness). So a normal worker request resolves to the worker payer and is not reported as a fallback.
- `RoutePlan` fields:
  - `ok`, `dryRun: true`, `domainId`, `role`, `route` (or `null`), `blockReason`, `blockCodes`
  - `requestedPayer`, `requestedPayerSource`, `effectivePayer`, `fallbackUsed`, `paidFallbackUsed`,
    `paidFallbackAllowed`
  - `funding`: `{ role, usage, billingClass, authSlot, entitlement, creditBalance, effectiveThreadPayer,
    effectiveWorkerPayer }`
  - `capacityState`, `quotaState`, `healthState`
  - `candidates`: every route × host, each with its `rejections: { code, reason }[]`, `primary`, `viable`,
    `selected`, `rank`, `billingClass` and `entitlementStatus`
  - `registryErrors`
- Ranking order: default payer for its provider → `preferredRoutes` → `billingPreference` (default native →
  bundled → free_tier → api_credits → free_local → paid_overage) → known capacity → known quota →
  `localityPreference` (local → contained → remote_rex → cloud) → free concurrency → route id → host id.

## Failover chain guard

`guardFailoverChain(registry, { chain, domainIds, switchAll, role?, requiredCapabilities?, providerAccounts? }, runtime)`
audits an ordered backup chain, for example `NeonApi → Opus → Fable → Neon → GPT → Local`. `chain[0]` is the
primary; every later hop is planned with `fallbackHop: true`, so it needs a verified entitlement. With
`switchAll` (`backup.all=true`) a hop must be allowed in **every** affected domain.

Each hop reports `allowed` and `codes`, plus, for each domain, `effectivePayer`, `billingClass`, `entitlementStatus`
and `codes`. The hop-level codes are:

- `cross_domain_jump`: every route of the model is outside the domain.
- `unverified_entitlement_jump`
- `bundled_entitlement_jump`
- `no_route`
- `unknown_requested_model`

With the default snapshot and no verified entitlements, only `Local` passes with `switchAll` across both domains.
Verified `work-sub` and `personal-sub` unlock `Opus`, with each domain on its own payer.

## Shadow telemetry and evidence gate

There are no live paid probes and no silent cross-domain fallback. Shadow evidence only comes from passively
observing executions that the existing path ran anyway.

`buildShadowTelemetryRecord(registry, plan, observed?)` returns `{ ok: true, record }` or `{ ok: false, error }`.
`ObservedExecution.source` must be `"passive_observation"`. The builder refuses:

- `live_probe_forbidden`
- `execution_despite_block` (something ran for a blocked plan)
- `observed_payer_mismatch` / `observed_host_mismatch` (the execution silently fell back somewhere else)
- `cross_domain_route`

A `ShadowTelemetryRecord` (`schema: "log.routing.shadow/1"`, `mode: "shadow"`, `liveProbe: false`, `crossDomain: false`
as literal types) carries:

- `requested` (payer and its source), `selected`, `blockReason`
- `credentialRef: { authSlot }`, never a secret
- `billingClass`, `usage`, `effectiveThreadPayer`, `effectiveWorkerPayer`, `fallbackUsed`, `paidFallbackUsed`
- three separate money facts:
  - **(a) `entitlement`**: `declared` / `verified` / `unknown`
  - **(b) `meteredValuation`**: `{ kind: "token_priced_valuation", usd, basis: "list_price_per_mtok", isInvoice: false,
    isCashOutOfPocket: false }` = measured tokens × list price. It is *not* an invoice and *not* cash spent after
    credits or plans. Without both tokens and prices it is `"unknown"`.
  - **(c) `creditBalance`**: `{ status: "verified", remainingUsd, observedAt }` only from a verified observation,
    otherwise `{ status: "unknown" }`. It is never derived from the valuation.
- `tokens`, `hostId`, `latencyMs`, and `result` (`verified_ok` / `verified_error` / `unverified` / `not_observed`)

`evaluateShadowEvidenceGate(records, { domainId, routeId?, minRecords = 20, maxErrorRate = 0.05,
requireVerifiedEntitlement = true, maxPaidFallbacks = 0, requireKnownBalanceFor = [api_credits, paid_overage] })`
returns `{ promote, recommendedMode: "shadow" | "active", checks, counts }`. The checks are `enough_records`,
`passive_only`, `no_cross_domain`, `verified_results`, `error_rate`, `verified_entitlement`, `no_paid_fallback` and
`credit_balance_known`. The gate only recommends; nothing is switched to enforcement here.

## Existing slots

`buildDefaultRegistrySnapshot()` (alias `registryFromExistingSlots()`) builds the registry from code constants only:

- Every `MODELS` alias becomes a model, plus `Local`. `WORKER_MODELS` become `worker:<id>`; Claude workers run
  through `WORKER_HARNESS` (`claude-code`) and Gemini workers through `pi`.
- `AnthropicAccount` `ap` maps to `work` (org) and `personal` maps to `personal`.
- The payers are:
  - `work-sub` / `personal-sub`: native plan, pi slots `anthropic` / `ANTHROPIC_PERSONAL_KEY`, declared
  - `work-api`: Google key, `api_credits`, declared, approved for `work` only
  - `personal-bundle`: agy pro, `bundled_subscription`, entitlement unknown, no API access, so Neon is never paid
    by it
  - `<acct>-worker-sub` / `<acct>-worker-api`: Claude Code / Gemini worker accounts
  - `local`: `free_local`
  - GPT's sign-in has no declared owner, so it sits under `unassigned`, which no domain authorizes.
- The `preferredRoutes` keep today's Neon/Opus defaults instead of an alphabetical tie-break:
  - work: `NeonApi:work`, `Opus:work`, `Fable:work`, then workers, then `Local:local`
  - personal: `Neon:personal`, `Opus:personal`, `Fable:personal`, …
  - In the personal domain, Neon is rejected (bundle), so Opus is chosen.
- Paid fallback is off in both domains.

`quotaPressureFromPlanStates(plans)` turns `usage/quota.ts` `planStates()` output into a `QuotaPressureEntry` map:
`claude` → `anthropic` and `ai-pro` → `agy`, only for values starting with `capped`.

## Automatic recovery and credentials

The controller in `harness/failover.ts` sets `fallbackOnly` because every candidate after a halt is a
replacement, including the first entry of `backup.chain`. It checks the configured Claude account and
the affected domains before selecting a signed-in candidate. A fleet switch includes the default domain
and both sets of overrides. A single-thread switch resolves thread and room policy and holds on conflicts.
A failed switch never continues the turn.

The controller accepts trusted payer observations through `entitlements`. Production supplies none today.
Consequently automatic recovery can only choose a configured IP-loopback Local endpoint. If none is available,
the controller reports a hold. Explicit model choices remain available. The Usage shadow setting controls
reporting independently of this safety check.

Pi resolves Anthropic through the selected account slot and its matching Keychain item. The Anthropic
and Google thread adapters decline ambient credentials if their slot is empty. Changing the Claude account
does not change the Google payer. A provider quota window cannot verify the entitlement of a specific payer.
A selected entitlement describes the plan. Only an observed execution can establish what actually ran.

The login command pins the named Claude slot even when the active thread uses the other account.
Concurrent refreshes preserve the latest slot on a no-op. A failed switch or unconfirmed continuation
does not count as a successful recovery. Implicit nested calls and sidebar AI pause when their active
model is unavailable. Explicit nested model choices still work.

Agent jobs require a recorded account. An observed contradictory Claude organization blocks launch
where that evidence is available. The cache is process-local and does not establish identity in every
child process. AP Claude and Gemini launches and resumes require the selected credential. Personal
interactive Claude uses its dedicated configuration directory. Shell jobs keep their existing environment.
