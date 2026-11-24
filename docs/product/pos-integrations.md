# POS integrations

Owner direction, 2026-11-24: study each provider's current documentation and build
connectors individually before selling them. A platform administrator grants a
specific provider to a specific restaurant; the restaurant then authorizes its
own account through an assisted, self-service setup inside Xprout.

**Current delivery is a development foundation and Square Sandbox connector,
not a production-compatible POS offering. Square has passed credentialed API
and native-backend acceptance in Sandbox; full application and operational
acceptance remain open.** Registration, authorization, an API-created order and
actual kitchen delivery are different pieces of evidence.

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
| Clover | Platform atomic orders, merchant authorization and external-tender bookkeeping; semi-integration has separate processing requirements | Connector not implemented. Confirm the applicable program/region permits the offered payment flow. Atomic creation has no verified retry/deduplication contract yet. Obtain test merchant and validate printer/KDS behavior separately. |
| Lightspeed Restaurant | K-Series Order and Pay and OAuth; access restricted to partners/approved merchants | Connector not implemented. Obtain partner/demo access and identify the exact series. An L-Series or retail API is not covered by a K-Series integration. |
| Aloha / NCR Voyix | Exact Aloha edition/API family must be established through provider onboarding | Connector not implemented. Product-specific ordering documentation, authorization, site prerequisites and test access are missing. Do not treat Aloha Cloud and installed Aloha as identical. |
| Oracle MICROS Simphony | STS Gen 2; organization/property/revenue-center configuration and cloud versus location authentication | Connector not implemented. Oracle onboarding and a configured test environment are missing. Local transport certificates and cloud authentication are separate paths. |
| PAR | Direct PAR POS REST Order/Settings APIs versus separate PAR Ordering and Punchh products | Connector not implemented. Request the exact PAR POS APIINT access/validation contract from the POS API team. Punchh registration is not POS authorization. |
| Saipos | Public Orders API supports incoming delivery, takeout, ticket and table orders, with separate accreditation and homologation | Public Orders documentation and developer registration path found. Connector, issued test-store credentials, evidence and homologation remain open. Data API and Logistics API are different products. |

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
- Saipos: [platform](https://saipos.com/),
  [Orders API/accreditation](https://saipos-docs-order-api.readme.io/reference/introducao),
  [Orders setup](https://saipos-docs-order-api.readme.io/reference/guia-pratico-de-integra%C3%A7%C3%A3o),
  [Data API scope](https://saipos-data-api.readme.io/reference/introducao).

The commercial access requests, missing application fields and reviewable request
draft are in [POS provider access](pos-provider-access.md). They have not been
submitted. Provider approval and operational acceptance are part of delivery,
not a completed checkbox in the registry.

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

## Configure the Square development environment

1. Use Xprout's existing **fake-data development database**, native identity and
   administrator data authority (`OWNED_AUTH_ENABLED=true` and
   `OWNED_ADMIN_MENUS_ENABLED=true`). The end-to-end order and verified-payment
   seams also require `OWNED_ORDER_DATA_ENABLED=true` and
   `OWNED_PAYMENT_DATA_ENABLED=true`. Do not copy production data.
2. Apply `supabase/migrations/20261124120000_pos_sandbox.sql` to development
   through the existing database migration process. The guarded owned counterpart
   is prepared under `docs/owned-schema/` but has not been applied to production.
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

Keep the entire eight-provider project open. Two Sandbox adapters are now
implemented (Square and Toast); only Square has credentialed API/backend
evidence. No production connector is accepted. The next credentialed path is
the prepared Saipos Developer registration, requiring the owner's real company
details and direct password entry. Use issued test-store evidence to resolve its
documented authentication/receipt/status ambiguities before automatic dispatch.

Exercise Xprout's complete Square setup/OAuth journey in the browser, then validate
Square's supported operational scope, kitchen routing and production worker
before its release.
While access is being obtained, request the other providers' product-specific
documentation, sandbox and partnership approvals. Implement and accept each
connector against those actual contracts; do not invent endpoints or generic
merchant URL/token workarounds.

## Measured local checks

2026-11-24: the development migration was applied through the canonical runner
and recorded in the existing Supabase ledger. Its next plan reports already
applied. Reapplying the SQL inside a rollback-only probe also passed: five tables,
RLS enabled, browser privileges denied and foreign-tenant product/order links
rejected. Probe records were rolled back. TLS used the repository's pinned,
fingerprint-verified Supabase CA with hostname/certificate verification enabled.
The owned production migration has not been applied.

Surface critical mode: the original 13-file targeted suite passed 191 tests in
26.72 seconds. After Toast and provider routing were added, 216 tests passed
across 15 targeted files in 63.92 seconds with one worker. Two additional V3/V2
visibility regressions were then added: the final Toast suite passed all 14 tests
in 0.88 seconds. The final paid-order safety gate passed 26 data/runtime tests in 3.16 seconds.
Core POS TypeScript (including Toast) and scoped ESLint passed;
the real Square native-backend acceptance script was rerun after the shared
repository changes and passed again. Coverage includes adapters, security,
OAuth, provider routing, data and existing owned order/payment/source/webhook seams.
The surrounding component lint retains zero errors
(three pre-existing warnings in the surrounding components). No local server,
full application build, Docker or production changes were performed. See the
Journal entry for final check counts and external acceptance status.
