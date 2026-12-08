# POS integrations

The U.S. launch targets seven North American POS provider families. Each
connector requires its own implementation and acceptance before it is offered
to restaurants. A platform administrator enables a specific provider for a
specific restaurant. The restaurant then authorizes its own account through
guided setup in Xprout.

**Square, Toast, Clover, Oracle Simphony and PAR POS have development Sandbox
adapters.** Square has passed credentialed Sandbox API and native-backend
checks. Its guided browser authorization and operational acceptance remain
open. Toast, Clover, Simphony and PAR await credentialed acceptance after
mocked contract checks. Lightspeed K-Series and NCR Voyix Aloha still require
implementation. All seven providers still require production acceptance.

## Availability and trust boundaries

- Every restaurant starts with an empty provider allowlist.
- Superadmin → tenant → POS integrations changes that restaurant's allowlist.
  Restaurant owners and staff cannot grant providers to themselves.
- Settings → POS integrations contains the provider-specific guide and setup.
  Restaurant staff cannot open or call this settings API.
- Provider permission, connected account, accepted remote order, verified
  Sandbox payment and production acceptance remain distinct states.
- One active POS connection per restaurant prevents double dispatch.
- Disconnecting or removing permission erases the connection's saved tokens,
  increments its revision and prevents pending work from using that connection.
  Revocation does not retract a request already accepted by a provider.
- Accounts, product mappings, OAuth attempts and deliveries always carry a
  server-derived tenant ID. PostgreSQL triggers also reject a product or order
  belonging to another tenant. Browser roles have no table privileges.
- AES-256-GCM uses a dedicated `POS_ENCRYPTION_KEY`; tenant, provider and Sandbox
  identity are authenticated additional data. Neither credentials nor ciphertext
  are returned in a connection DTO. OAuth attempts are signed, expire after ten
  minutes and are consumed once, bound to tenant, actor and browser session.
- All new POS mutations and outbound operations reject `NODE_ENV=production`.
  `POS_SANDBOX_ENABLED=true` is additionally required. This is deliberately not
  a release switch for a production connector.

## Provider study and implementation status

Documentation checked 2026-11-24. The same sources and provider-specific steps
are embedded in `src/lib/pos/registry.ts` and displayed inside the app.

| Provider | Studied integration contract | Implementation and external requirement |
| --- | --- | --- |
| Square | OAuth, locations, catalog variation search, Orders, external Payments, PayOrder and order readback | Developer application/test seller configured. Credentialed Sandbox API and native development backend order/payment/replay/readback checks passed. Full browser OAuth/setup and kitchen/printer acceptance remain open. |
| Toast | Menus v3 for ordering partners, explicit Menus v2 for custom access; Orders v2 write requires partner/custom authorization. Unique `externalId` supports ambiguous-timeout recovery. | Sandbox adapter and developer-assisted setup implemented, mocked contract tests passing. Credentialed acceptance, payment integration, customer self-service authorization and commercial certification remain open. |
| Clover | Platform Sandbox merchant and inventory reads, expiring OAuth, atomic pickup orders, read-only reconciliation | Adapter, OAuth routes and single-use credential refresh implemented and tested with mocks. The U.S. test merchant has the approved private Web app, 2FA and a USD 5.00 fixture. Credentialed OAuth needs a configured HTTPS development callback and linked take-out type. Direct merchant-token setup repeatedly redirects to federated login. External tender and kitchen routing remain open. |
| Lightspeed Restaurant | K-Series Order and Pay and OAuth; access restricted to partners/approved merchants | Connector not implemented. Obtain partner/demo access and identify the exact series. An L-Series or retail API is not covered by a K-Series integration. |
| Aloha / NCR Voyix | Exact Aloha edition/API family must be established through provider onboarding | Connector not implemented. Product-specific ordering documentation, authorization, site prerequisites and test access are missing. Do not treat Aloha Cloud and installed Aloha as identical. |
| Oracle MICROS Simphony | STS Gen2 Cloud Lab, scoped Menus V2 and training check calculation, creation and readback | Sandbox adapter and single-attempt reconciliation implemented and tested with mocks. Pending Oracle partner provisioning, a configured test property/revenue center and credentialed acceptance. |
| PAR POS | Direct PAR POS Cloud REST APIINT Settings and Order services | Sandbox adapter and single-attempt reconciliation implemented and tested with mocks. The operator pins one issued location token and attests its currency. Pending a provisioned APIINT store and credentialed validation of quote, reference and line readback. |

Official references:

- Square: [Sandbox](https://developer.squareup.com/docs/devtools/sandbox/overview),
  [OAuth](https://developer.squareup.com/docs/oauth-api/overview),
  [external payments](https://developer.squareup.com/docs/payments-api/take-payments/external-payments),
  [Orders visibility](https://developer.squareup.com/docs/orders-api/create-orders).
- Toast: [API permissions](https://dev.toasttab.com/doc/devguide/apiOverview.html),
  [partnership](https://doc.toasttab.com/doc/devguide/integrationDevProcess.html),
  [timeout recovery](https://dev.toasttab.com/doc/devguide/apiHandlingRequestTimeouts.html).
- Clover: [atomic orders](https://docs.clover.com/dev/docs/create-an-atomic-order),
  [integration/payment requirements](https://docs.clover.com/dev/docs/application).
- Lightspeed: [API access](https://api-portal.lsk.lightspeed.app/quick-start/intro),
  [online ordering](https://api-portal.lsk.lightspeed.app/guides/tutorials/online-ordering-basics).
- NCR Voyix: [current developer portal](https://developer.ncrvoyix.com/).
- Oracle: [integration onboarding](https://www.oracle.com/europe/food-beverage/restaurant-pos-systems/pos-integrations/partners/),
  [current STS Gen 2 guide](https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/introduction.html),
  [version-specific configuration](https://docs.oracle.com/cd/F32325_01/doc.192/f32328/c_web_service.htm).
- PAR: [POS-specific access/support](https://developers.partech.com/docs/parpos-cloud-apis/soap/contactus),
  [POS APIs](https://developers.partech.com/docs/parpos-cloud-apis/),
  [REST Order Service](https://developers.partech.com/docs/parpos-cloud-apis/rest/orderservice),
  [Ordering changes](https://developers.partech.com/docs/ordering-api/api-changelog).

See [POS provider access](pos-provider-access.md), [partner application drafts](pos-partner-applications.md)
and [PAR and Aloha contracts](pos-provider-contracts.md) for provider requirements
and outstanding steps. Earlier Saipos research is archived in the
[deferred research appendix](pos-provider-access.md#deferred-research-saipos-brazil).

## Toast development connector

The second executable adapter supports only nonproduction, immediate pickup
with fixed-price, discrete, unmodified items visible to ordering partners. It
authenticates the issued machine client, checks restaurant identity/currency and
TAKE_OUT dining option, loads Menus v3 by default, maps group/item GUID pairs, quotes through
Orders v2 and checks the frozen Xprout amount/currency before submission. Retry
reads the provider-assigned `namingAuthority:orderUUID` first; conflict/ambiguous
submission recovery verifies the same reference, item quantities and exact total.
Status distinguishes NEEDS_APPROVAL from selection firing/readiness evidence.

Set server-only `TOAST_SANDBOX_ORIGIN` to the exact Toast-issued HTTPS test origin
and permit only that host through development egress after access is granted.
There is no guessed default host or tenant-controlled URL. Production and
non-Sandbox hosts are refused before credentials reach the network. The advanced
developer credential input accepts encrypted JSON with `clientId`, `clientSecret`,
`diningOptionGuid`, assigned `namingAuthority` and optional `menuGuid`; location is
the issued restaurant GUID. Explicit `menuApiVersion: "v2"` is reserved for
authorized custom integrations; ordering partners require v3 and
`menus.channel:read`. V3 trusts Toast's authenticated channel filtering; V2
requires ordering visibility at every menu/group/item. There is no fallback
from v3 to v2 on access failure. Credentials are neither returned nor logged.

The shared repositories and workbench now select the actual provider for
connections, mappings, frozen payloads, queueing and readback. A job's provider
is read from the authorized database; it is never silently dispatched to Square.
Existing Square token/OAuth refresh behavior remains provider-specific.

Toast has no standalone synthetic-payment operation in this implementation.
The workbench hides that unsupported action. Already paid or progressed Xprout
orders are blocked before Toast dispatch; only pending development test orders
may create the unpaid check. Credentialed Toast tests, customer
self-service authorization, payment/refund/cancel scope, kitchen acceptance and
certification are outstanding. The public commercial partnership process includes
signed agreements before issued Sandbox access, certification, and alpha/beta
restaurants before general availability. A customer-specific custom integration
is a separate authorization through that restaurant's Toast representative.

## Clover development connector

The Global Developer Dashboard has a U.S. Sandbox private Web app named
`Xprout`. Merchant Read, Inventory Read, and Orders Read and Write permissions
were saved with the owner's approval. Payments and Ecommerce remain disabled.
The owner completed 2FA; the Sandbox profile now reports it as on. The app was
installed on the existing U.S. Test Merchant under its FREE plan after the
owner approved the installation agreement. The listing shows "Open the app"
(disabled because no launch URL is configured), and the developer list shows
one install. A synthetic `Xprout Sandbox Test Item` exists at USD 5.00, available,
revenue, without taxes, modifiers or printing labels. The owner rotated the
app secret, and the App ID and rotated secret were stored and verified in the
ignored, owner-linked `.env.local`. The merchant access token remains absent
and credentialed Clover checks are pending. The API-token welcome requires
browser location access, specifically authorized by the owner. The merchant
needs an active order type linked to Clover's
`TAKE-OUT-TYPE` and a fixed-price revenue inventory fixture without modifiers
or age restrictions. For the acceptance script, use a fixture whose total for
two units has no taxes, fees, or discounts. [Clover permissions](https://docs.clover.com/dev/docs/permissions) and [Sandbox install](https://docs.clover.com/dev/docs/gdp-install-your-app-to-a-test-merchant).

The token welcome's Get Started action remained in Loading. After refreshing,
opening API tokens repeatedly returned the session to Clover's federated login,
including when navigating through the authenticated Settings menu. A fresh
developer login and test-merchant launch restored other dashboard pages but
did not resolve API-token access. Manual account/browser recovery is pending;
the cause is unverified. Do not repeat 2FA setup or claim a token exists.
The order-types screen had no custom types; the name-only Add dialog was
cancelled without saving because it did not expose the required system link.
Verification of the linked take-out type is pending. [Test token procedure](https://docs.clover.com/dev/docs/merchant-id-and-api-token-for-development).

The guided OAuth implementation signs an opaque Clover nonce, binds the
database attempt to the initiating tenant, actor and session, verifies the
merchant and encrypts the expiring token pair. The callback consumes the
nonce before calling Clover. A durable refresh lease prevents replay of a
single-use refresh token after a lost response. Completing the browser flow
requires the registered HTTPS development site URL, Alternate Launch Path
and callback, then the linked take-out type and credentialed acceptance.
See [Clover Sandbox OAuth](pos-clover-oauth.md).

The developer-assisted acceptance script requires a Clover-issued Sandbox
test merchant access token and merchant ID.
Put them in the repository's ignored `.env.local` as
`CLOVER_SANDBOX_ACCESS_TOKEN` and `CLOVER_SANDBOX_MERCHANT_ID`. Set
`POS_SANDBOX_ENABLED=true` in that file. Optionally set
`CLOVER_SANDBOX_FIXTURE_NAME` to the exact fixture name. The adapter uses
`https://apisandbox.dev.clover.com` and blocks production. The application
development egress allowlist must permit that exact host when testing through
Xprout. [Clover REST API environments](https://docs.clover.com/dev/docs/making-rest-api-calls)

```shell
node --import tsx scripts/pos-clover-sandbox-check.mjs
node --import tsx scripts/pos-clover-sandbox-check.mjs --apply
```

The first command reads the merchant and up to five catalog pages. The second
makes one synthetic pickup order with two units of the selected fixture. It writes
`CLOVER_SANDBOX_ACCEPTANCE_STATE` to `.env.local` before calling Clover. That
state contains the attempted flag, merchant, frozen payload and reference. The
script appends the external order ID to the same record after verified readback.
Subsequent runs reconcile that ID through GET only, including runs with
`--apply`. The script reports stage results and generic errors. Keep its
state and credentials in the ignored file.

If the attempt record has no external ID, search the Sandbox merchant dashboard
for the order title or note `Xprout <reference>`. Put the matching remote ID in
`CLOVER_SANDBOX_ACCEPTANCE_ORDER_ID` in `.env.local`, then run the read-only
check. If the dashboard has no clear match, leave the attempt for review.
Keep the acceptance state through recovery. If a process crashed, first
confirm it has stopped before removing its stale ignored lock file
`.env.clover-sandbox-check.lock`. The lock has no automatic expiry. The
[local acceptance environment helper](../../scripts/lib/pos-local-acceptance-env.mjs)
preserves an existing same-app `.env.local` symlink and refuses replacement
when it detects a changed link target or configuration.

Xprout's durable delivery blocks a second create when a Clover job has any
prior attempt. The admin can reconcile an uncertain job by entering the remote
order ID. Readback checks the merchant-scoped order, reference, currency, total
and item quantities against the frozen delivery. Clover's atomic checkout
quotes the order before the single create call. API acceptance leaves kitchen
delivery `NOT_VERIFIED`. Payment recording and printer/KDS dispatch remain
open. [Atomic orders](https://docs.clover.com/dev/docs/create-an-atomic-order) and [order readback](https://docs.clover.com/dev/reference/ordergetorder).

## Simphony and PAR development connectors

- **Oracle MICROS Simphony.** The Sandbox adapter checks the assigned Cloud Lab
  organization, property, revenue center, currency and pickup configuration.
  It validates menu mappings, calculates the frozen amount, submits a single
  training check and verifies it through readback. The acceptance script uses
  the same local environment helper as Clover. [Simphony setup](pos-simphony.md)
- **PAR POS.** The APIINT adapter pins the fingerprint of the operator's
  location token and verifies the provisioned location name over the Settings
  API. Xprout uses that fingerprint as its local identity and uses the
  operator-attested currency. The public API omits stable location IDs and
  currency. A quote must preserve the frozen amount and distinct line identities
  before the adapter can attempt a single create. [PAR provider contract](pos-provider-contracts.md#par-pos-cloud-rest)

## Configure the Square development environment

1. Use Xprout's existing **fake-data development database**, native identity and
   administrator data authority (`OWNED_AUTH_ENABLED=true` and
   `OWNED_ADMIN_MENUS_ENABLED=true`). The end-to-end order and verified-payment
   seams also require `OWNED_ORDER_DATA_ENABLED=true` and
   `OWNED_PAYMENT_DATA_ENABLED=true`. Do not copy production data.
2. Apply `supabase/migrations/20261124120000_pos_sandbox.sql` and
   `supabase/migrations/20261124121000_pos_clover_oauth.sql` through the
   canonical development migration process. The guarded owned counterparts
   under `docs/owned-schema/` remain unapplied in production.
3. Set `POS_SANDBOX_ENABLED=true`. Set a separate, securely generated 32-byte
   hexadecimal `POS_ENCRYPTION_KEY` through the environment/secret manager.
   Never paste the key into a chat or commit it.
4. Create a Square Developer application and a test seller. Store the platform's
   `SQUARE_SANDBOX_APPLICATION_ID` and `SQUARE_SANDBOX_APPLICATION_SECRET` in the
   development secret manager.
5. Set `POS_SANDBOX_PUBLIC_URL` to the canonical development origin. Register
   `<origin>/api/admin/pos/square/callback` exactly in Square. HTTPS is required
   except for the documented HTTP `localhost` development callback.
6. Xprout's development egress guard remains active. If online Sandbox tests are
   intentionally enabled, add only `connect.squareupsandbox.com` to
   `DEV_OUTBOUND_ALLOW_HOSTS`, preserving the existing allowlist. Do not enable
   real Stripe, Telegram, CRM, AI or other outbound effects.
7. Open the intended test seller's Sandbox Dashboard in the same browser before
   starting OAuth. Square Sandbox does not perform seller login from the
   authorization page. Grant only `MERCHANT_PROFILE_READ`, `ITEMS_READ`,
   `ORDERS_READ`, `ORDERS_WRITE`, `PAYMENTS_READ` and `PAYMENTS_WRITE`.
8. In Xprout, have a superadmin enable Square for the development restaurant.
   The restaurant administrator opens Settings → POS integrations, follows the
   guide, authorizes the test account and selects its location.
9. The advanced personal Sandbox-token form is only a developer setup aid.
   Customer authorization should use OAuth. OAuth access tokens are refreshed
   server-side; refresh cannot change the connection's merchant or location.

Run `node scripts/pos-readiness.mjs` for a value-free configuration report.
It does not connect, mutate data, provision accounts or claim acceptance.

## Current Square order flow

1. Load the eligible Sandbox catalog and match each Xprout development product
   to its Square variation. Mapping uses the provider's ID, version, currency and
   price, not caller-supplied monetary values.
2. Place an immediate pickup order through Xprout. The first supported flow is
   simple fixed-price items in USD/CAD/GBP/EUR/AUD/BRL. No customer name, contact
   information or address is exported; the remote pickup recipient is synthetic.
3. New non-online-payment orders enqueue a delivery inside the order transaction.
   Online-payment orders enqueue only after verified payment changes them to
   `paid`. The verified Stripe webhook and confirmation synchronization share
   the same durable intention. A disabled feature performs no POS schema query.
4. After commit, a bounded `after()` callback attempts up to three queued rows.
   It derives the connection owner from the database and revalidates current
   ownership and provider permission. Network work never holds a SQL transaction.
5. A claim persists the exact payload and uses a two-minute lease. Every retry
   uses the same delivery-based Square idempotency key and rereads order status.
   A canceled or unpaid order cannot be retried into the POS.
6. Provider errors are generic and do not include credentials or raw bodies.
   Timeouts, redirects and oversized responses are refused. Failed sends remain
   durable with backoff and a maximum of five attempts. Post-response callbacks
   are not a durable scheduler: recovery currently occurs on a later order or
   through the explicit send/retry control. A production worker is still required.
7. Read the external order ID and pickup status back from Square. A submitted
   unpaid order proves API acceptance only; it may not appear in the POS product.
8. The explicit synthetic-payment button records an `EXTERNAL` / `OTHER` tender
   in Square Sandbox, calls PayOrder and verifies the actual Payment is
   `COMPLETED`. It neither charges a real card nor changes Xprout payment evidence.

Unsupported modifiers, allergy/preparation notes, ingredient changes, schedules,
taxes, discounts, tips, delivery fees, missing mappings, price/total mismatches and
unsupported currencies **block delivery rather than silently losing semantics**.
They are production blockers, not completed integration features.

Reconnecting increments the connection revision. Old mappings cannot silently
apply to a different seller/location. Old attempted deliveries are retained and
must be reconciled before resubmission; reconnecting does not create new delivery
identities to bypass provider idempotency.

## Acceptance before offering a connector for sale

Record provider, product/version, country, supported order modes, payment path,
environment, application permissions and reproducible evidence for each item:

- Superadmin grants only the selected provider to the selected tenant; owner
  connects; staff, foreign tenants and revoked access are refused.
- Actual provider authorization, correct store selection, renewal, revocation,
  expired/replayed callback refusal and disconnect work with real test accounts.
- Real provider catalog synchronization covers variations, required/optional
  modifiers, availability, taxes and price/currency rules for the offered scope.
- A customer order placed in Xprout reaches the intended POS and its actual
  kitchen/printer path without retyping or lost notes/options.
- Payment is verified without double charging; totals, tips, fees, refunds and
  cancellation reconcile with the responsible payment system.
- Provider status returns to the intended Xprout order without regressions.
- Duplicate requests, timeout after remote acceptance, restart, expired leases,
  rate limits and unavailable providers do not lose or duplicate an order.
- Pending/failed deliveries are visible, recover automatically through a durable
  worker and have a documented reconciliation and support process.
- The in-app tutorial is followed by someone unfamiliar with the POS; record
  product/version-specific screenshots only after observing the actual UI.
- Required provider approval/certification, webhook authentication, full CI,
  migration rehearsal and explicit production release approval are complete.

**Current commercial acceptance: not passed.** Credentialed Square Sandbox API
and backend checks passed for the narrow scope below. They do not establish
the complete browser authorization journey, operational kitchen delivery or
production compatibility. No production claim is allowed solely because the
provider appears in the registry.

## Reproduce credentialed Square Sandbox checks

The local developer application and default test seller were configured on
2026-11-24. The registered callback is
`http://localhost:3000/api/admin/pos/square/callback`. Sandbox credentials and the
dedicated encryption key are stored only in ignored local configuration.

These are explicit synthetic writes to Square Sandbox and, for the second
command, the existing Aurora development fixture. Neither charges a real card.
Both commands default to a value-free, non-writing mode without `--apply`.

```sh
node --import tsx scripts/pos-square-sandbox-check.mjs --apply
node --import tsx scripts/pos-square-sandbox-flow.mjs --apply
```

The first seeds a synthetic catalog item, verifies the location/catalog, creates
and replays the same pickup order, records and replays its synthetic external
payment, and verifies order readback. The second validates the pinned development
database and TLS CA, creates/reuses an Aurora native order and transactional
delivery row, submits it to Square, confirms repeat claims preserve that
submission, records the synthetic payment and persists provider status in Xprout.
Stable references/idempotency keys and saved local identifiers make reruns reuse
the same acceptance records. Both credentialed checks passed, including repeat
execution of the native backend check. Readback was `OPEN` / `PROPOSED`; the
synthetic Payment was verified `COMPLETED`. This is API/backend evidence, not a
kitchen acknowledgement.

Square can briefly return an `APPROVED` Payment immediately after PayOrder.
The adapter now makes at most four verified reads with bounded backoff before
reporting an unconfirmed payment; these reads never create another tender.
Synthetic payment does not alter Xprout's own payment evidence.

The full Xprout browser wizard, actual OAuth grant/refresh/revoke journey and
physical POS/KDS/printer have not been exercised with this account. Automated
OAuth tests do not replace that acceptance. A Sandbox dashboard screenshot
confirms the configured environment only, not kitchen receipt.

## Next work

1. Complete Square's guided setup in the browser, including OAuth grant,
   location selection, refresh, revocation and reconnect. Verify recovery
   after an ambiguous submission and process restart, then confirm kitchen
   routing and durable worker behavior before release.
2. Obtain U.S. commercial Toast ordering-partner access and a Sandbox
   restaurant. Verify the Menus V3 and Orders flow with the assigned client and
   scopes, then test operator-visible order acceptance.
3. Register the HTTPS development callback in Clover and verify the linked
   take-out type. Exercise the real OAuth authorization, expiring grant,
   refresh and reconnection flow, followed by Sandbox order acceptance and
   read-only reconciliation. Recover direct merchant-token access for the
   developer-assisted path. Validate external tender and kitchen routing
   separately.
4. Obtain an Oracle STS Gen2 Cloud Lab and a provisioned PAR APIINT store.
   Run credentialed synthetic pickup and recovery checks.
5. Obtain Lightspeed K-Series demo access and an authenticated order readback
   contract. Confirm the NCR Aloha edition, ordering contract and assigned test
   site. Implement and verify each connector after those prerequisites are met.

## Measured local checks

2026-11-24: the development migration was applied through the canonical runner
and recorded in the existing Supabase ledger. Its next plan reports already
applied. Reapplying the SQL inside a rollback-only probe also passed: five tables,
RLS enabled, browser privileges denied and foreign-tenant product/order links
rejected. Probe records were rolled back. TLS used the repository's pinned,
fingerprint-verified Supabase CA with hostname/certificate verification enabled.
The incremental Clover OAuth development migration `20261124121000` was applied
through the canonical runner. Its repeat plan reported it already applied. The
development schema, RLS and denied browser-privilege probe all passed.
The owned production counterparts remain unapplied.

Surface critical mode: the original 13-file targeted suite passed 191 tests in
26.72 seconds. After Toast and provider routing were added, 216 tests passed
across 15 targeted files in 63.92 seconds with one worker. Two additional V3/V2
visibility regressions were then added: the final Toast suite passed all 14 tests
in 0.88 seconds. The final paid-order safety gate passed 26 data/runtime tests in 3.16 seconds.
After Clover and reconciliation were added, 246 tests passed in 16 targeted
files in 45.55 seconds with one worker, including 17 Clover contract tests.
The latest checkpoint passed 422 targeted tests across 22 files with one
worker. The two runs covered 70 existing integration seam tests in 20.95
seconds and 352 POS tests in 13 seconds.
Strict core POS TypeScript (including Simphony, PAR and Clover OAuth) passed.
Scoped ESLint for all changed code passed; the final client and readiness
script reruns have zero errors or warnings. The real Square native-backend
acceptance script was rerun after the shared repository and incremental
OAuth schema changes and passed again, reusing its saved synthetic order and
payment. Coverage includes adapters, security,
OAuth, provider routing, data and existing owned order/payment/source/webhook seams.
Earlier surrounding-component lint had zero errors and three existing warnings.
No local server,
full application build, Docker or production changes were performed. See the
Journal entry for final check counts and external acceptance status.
