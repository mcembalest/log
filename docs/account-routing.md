# Account-aware routing (increment 1)

`harness/account-routing.ts` is a pure, declarative layer that answers one question without spending anything:
*for this data domain and request, which model, on whose account, paid by what, on which host — and why not the
others?* It reads no config, auth store, Keychain, clock or network, and writes nothing. Nothing calls it yet; the
seams below are where later increments can hook it in.

## The six axes

| Axis | Registry entry | Key fields |
| --- | --- | --- |
| Account / principal | `AccountEntry` | `accountId`, `principal`, `orgBoundary` (`work` / `personal` / `local` / …), optional `anthropicAccount` (`ap` / `personal`) |
| Entitlement / payer | `PayerEntry` | `payerId`, `accountId`, `billingKind` (`subscription` / `included_credits` / `metered_api` / `free_local`), `provider`, `authSlot`, `allowedDomains?`, `quotaKey?`, `healthKey?` |
| Model | `ModelEntry` | `modelId`, `modelRef: ModelRef`, `capabilities` (`chat`, `codemode`, `vision`, `sys1`, `worker`, …), `alias?` / `workerId?` |
| Harness | `ModelEntry.harness` | `pi` / `claude-code` / `codex` / `agy` / `local` / … |
| Compute host | `HostEntry` | `hostId`, `locality` (`local` / `contained` / `remote_rex` / `cloud`), `capabilities?` (e.g. `contained`), `maxConcurrency?`, `minFreeMemMiB?` / `minFreeDiskMiB?`, `allowedBoundaries?` |
| Data domain / goal | `DomainPolicy` | `domainId`, `orgBoundary`, `sensitivity`, `allowedAccounts`, `allowedPayers` (ordered; first is the default payer), `allowPaidFallback`, `requiredCapabilities?`, `crossBoundaryAuthorized?`, `preferredRoutes?`, `billingPreference?`, `localityPreference?`, `requireKnownCapacity?`, `requireKnownQuota?` |

A `RouteEntry` binds one model to one payer on a list of allowed hosts; the planner chooses among
route × host candidates.

`authSlot` is the **name** of an existing credential slot (a pi `auth.json` provider id such as `anthropic`,
`anthropic-personal`, `google`, `local`; or a worker account like `claude-code:ap`). Secrets never enter the
registry, and the validator rejects slot values that look like raw keys or tokens.

## Policy invariants

`validateRoutingRegistry(registry)` returns `{ ok, errors: { code, path, message }[] }`, sorted by path, then code.
It is pure and deterministic. Codes:

- Structure: `invalid_version`, `missing_id`, `duplicate_id`, `dangling_reference` (a route, payer or domain
  pointing at an unknown account, payer, model, host, domain or route), `empty_route_hosts`, `invalid_billing_kind`,
  `invalid_locality`, `invalid_concurrency`, `provider_mismatch` (a model's provider differs from its payer's).
- Credentials: `missing_auth_slot`, `secret_like_auth_slot`.
- Boundaries: `cross_boundary_leak` (a domain allows an account, or a payer's account, outside its `orgBoundary`
  and `crossBoundaryAuthorized`, or a payer whose account isn't in `allowedAccounts`), `payer_domain_mismatch`
  (a payer restricted by `allowedDomains`), `host_boundary_leak` (a preferred route places data on a host whose
  `allowedBoundaries` exclude it).
- Billing: `paid_fallback_without_metered_payer` (consent with nothing to consent to),
  `metered_only_without_paid_consent` (more than one payer, all metered, so every fallback would be paid, yet paid
  fallback is off).

The planner enforces the same rules per candidate, so a registry that skips validation still can't route across a
boundary:

1. **No cross-boundary routing.** A candidate whose account's boundary isn't the domain's own (or explicitly listed in
   `crossBoundaryAuthorized`) is rejected with `cross_boundary`. If a request names a payer the domain doesn't
   authorize, the whole plan blocks with `requested_payer_not_authorized`; it is never quietly re-routed.
2. **No paid fallback without consent.** A `metered_api` payer is allowed when it *is* the requested payer.
   As a fallback it needs `domain.allowPaidFallback === true`. `allowPaidFallbackOverride` can only tighten this:
   `false` forbids paid fallback, and `true` never grants what the domain doesn't.
3. **Unknown means unknown.** A missing `HostCapacity` snapshot gives `capacityState: "unknown"`; a missing quota map
   (neither `runtime.quotas` nor the host snapshot's `pressure.quotas`) gives `quotaState: "unknown"`. Unknown
   candidates stay allowed but rank below known ones, unless `requireKnownCapacity` / `requireKnownQuota` (on the
   runtime or the domain) turns them into `capacity_unknown` / `quota_unknown` rejections. A tripped provider with no
   `runtime.now` to expire its cooldown stays tripped.
4. **No placement on saturated hosts.** Memory and disk pressure (`HostCapacity.pressure` flags, or host overrides of
   the thresholds), quota pressure (with the `google` → `agy` alias that `admissionBlockers` uses), and
   `inFlight >= maxConcurrency` each reject the candidate.

## Dry-run contract

```ts
planRoute(registry, request: RouteRequest, runtime?: RuntimeState): RoutePlan
```

- `RouteRequest`: `domainId`, `requiredCapabilities?`, `requestedPayer?`, `requestedModel?`, `requestedHost?`,
  `allowPaidFallbackOverride?`.
- `RuntimeState` (every field optional): `now`, `health` (failover.ts `ProviderHealthEntry` map), `failover.cooldownMs`,
  `hosts` (`HostCapacity` by hostId), `inFlight` (by hostId), `quotas` (`QuotaPressureEntry` map),
  `requireKnownCapacity`, `requireKnownQuota`.
- `RoutePlan`:
  - `ok`, `dryRun: true`, `domainId`
  - `route`: the selected route, model, harness, payer, account, billing kind, host and locality, or `null`
  - `blockReason`: `invalid_registry` | `unknown_domain` | `unknown_requested_payer` |
    `requested_payer_not_authorized` | `unknown_requested_model` | `unknown_requested_host` | `no_routes` |
    `no_viable_candidate`, or `null`. With `no_viable_candidate`, `blockCodes` lists the sorted, unique rejection codes.
  - `requestedPayer` + `requestedPayerSource` (`request` or `domain_default`, the first entry of `allowedPayers`),
    `effectivePayer`, `fallbackUsed` (effective ≠ requested), `paidFallbackUsed` (a fallback onto a metered payer),
    `paidFallbackAllowed`
  - `capacityState`, `quotaState`, `healthState` (`known` / `unknown`) of the selected candidate. When the plan is
    blocked, each is `known` only if it was known for every candidate.
  - `candidates`: every route × host, in order of domain route preference, then route id, then host order. Each one
    carries its `rejections: { code, reason }[]` (all of them, not just the first), `viable`, `selected`, `rank`, and
    its own known/unknown states.
  - `registryErrors`: the validator's output.

Viable candidates are ranked by: requested payer first, then `billingPreference` (default
subscription → included_credits → free_local → metered_api), then `preferredRoutes`, then known capacity before
unknown, known quota before unknown, then `localityPreference` (default local → contained → remote_rex → cloud),
then most free concurrency, then route id and host id. Every key is total, so the same inputs always give the same plan.

## Existing slots

`buildDefaultRegistrySnapshot()` (alias `registryFromExistingSlots()`) builds the registry from code constants only:

- Every `MODELS` alias becomes a `ModelEntry` with the same `ModelRef`, plus `Local` (`LOCAL_PROVIDER_ID`).
- Every `WORKER_MODELS` id becomes `worker:<id>`. Claude workers run through `WORKER_HARNESS` (`claude-code`);
  Gemini workers run through `pi` with `geminiWorkerModelId`. Each gets one route per account, on the contained,
  local and remote-rex hosts.
- `AnthropicAccount` `ap` maps to account `work`, and `personal` maps to `personal`. The payers are
  `work-sub` (`anthropic`), `personal-sub` (`ANTHROPIC_PERSONAL_KEY`), `work-api` (`google`, metered),
  `personal-agy-sub` (agy pro plan), `<acct>-worker-sub` / `<acct>-worker-api`, and `local` (free_local).
- GPT's sign-in has no declared owner (drivers.ts reads it at runtime), so it sits under an `unassigned` account that
  no domain authorizes.
- The `work` and `personal` domains authorize their own account plus `local`, with `allowPaidFallback: false`.

`quotaPressureFromPlanStates(plans)` turns `usage/quota.ts` `planStates()` output into a `QuotaPressureEntry` map:
`claude` → `anthropic` and `ai-pro` → `agy`, and only for values starting with `capped`.

## Integration seams (non-invasive, for sequential review)

None of these are wired yet. Each one is a read-only call site; no existing behavior changes until a later increment opts in.

- **`harness/drivers.ts`**: `drivers()` already computes the who/how/ready rows. A later increment can annotate each
  option with `planRoute(...).candidates` for the matching route (`<alias>:<account>`, `worker:<id>:<account>`), and
  `notReady()` can consult `requested_payer_not_authorized` before changing `threads.*` / `workers.*` / `nightly.*`.
  `WORKER_MODELS`, `workerSelection()` and `isGeminiWorkerModel()` stay the source of truth.
- **`harness/failover.ts`**: `pickFallback()` walks `backup.chain`. A boundary- and billing-aware variant can pass
  `readHealthMap()` as `runtime.health` and `readPolicy().cooldownMs` as `runtime.failover`, then take
  `plan.route.modelRef` only when `plan.ok && !plan.paidFallbackUsed` (or when the domain consents). The circuit
  breaker and health store don't change.
- **`workers/capacity.ts`**: `hostCapacity(home)` gives `runtime.hosts.local`; `readQuotaPressure(home)` gives
  `runtime.quotas`. `admissionBlockers()` stays the admission gate for the queue. The planner only picks placement
  and never claims a slot (`claimWaiting` still enforces the shared CPU slot).
- **`usage/quota.ts`**: `quotaPressureFromPlanStates(quotaReport(...).plans)` fills in quota knowledge when no
  telemetry pressure exists.
- **`server/config.ts`**: the current `threads.model` / `threads.account`, `workers.model` / `workers.account` and
  `backup.chain` map onto a `RouteRequest` (`requestedModel` + `requestedPayer`). A future `routing.*` config path
  could hold domain policies; until then the default snapshot is code-only and no config schema changes.

## Not in this increment

No live wiring, no new scheduler, no new credential store, and no persistence of plans. Remote-rex and cloud capacity
snapshots must come from their own `hostCapacity` reports; until they do, those hosts plan as `capacityState: "unknown"`.
