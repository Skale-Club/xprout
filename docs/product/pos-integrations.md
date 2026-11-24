# POS integrations

Owner direction, 2026-11-24: study each provider's current documentation and build
connectors individually before selling them. A platform administrator grants a
specific provider to a specific restaurant; the restaurant then authorizes its
own account through an assisted, self-service setup inside Xprout.

**Current delivery is a development foundation and Square Sandbox connector,
not a production-compatible POS offering. No provider has passed credentialed
acceptance yet.** Registration, a permission checkbox, a green unit test and an
API-created order are different pieces of evidence.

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
| Square | OAuth, locations, catalog variation search, Orders, external Payments, PayOrder and order readback | Sandbox adapter and onboarding implemented, mocked HTTP tests passing. A real developer application and Sandbox seller are missing. |
| Toast | Menus/Orders; standard access is read-only; partner/custom integration is required to post orders. Unique `externalId` supports ambiguous-timeout recovery. | Connector not implemented. Obtain partner/custom ordering approval, assigned scopes and sandbox restaurant first. |
| Clover | Platform atomic orders, merchant authorization and payment program eligibility | Connector not implemented. Resolve the program's Clover-processing requirement before promising compatibility with Xprout's Stripe checkout. Obtain test merchant and validate printer/KDS behavior separately. |
| Lightspeed Restaurant | K-Series Order and Pay and OAuth; access restricted to partners/approved merchants | Connector not implemented. Obtain partner/demo access and identify the exact series. An L-Series or retail API is not covered by a K-Series integration. |
| Aloha / NCR Voyix | Exact Aloha edition/API family must be established through provider onboarding | Connector not implemented. Product-specific ordering documentation, authorization, site prerequisites and test access are missing. Do not treat Aloha Cloud and installed Aloha as identical. |
| Oracle MICROS Simphony | STS Gen 2; organization/property/revenue-center configuration and cloud versus location authentication | Connector not implemented. Oracle onboarding and a configured test environment are missing. Local transport certificates and cloud authentication are separate paths. |
| PAR | PAR POS Cloud APIs versus PAR Ordering; agreements, discovery and self-certification. Current Ordering cart flow differs from older order endpoints. | Connector not implemented. Confirm the product/API version, processor and partner sandbox contract before implementation. |
| Saipos | Data API is distinct from incoming-order integration | Connector not implemented. Obtain the incoming-order partner documentation and a test store. A Data API token is not evidence of order-write access. |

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
- NCR Voyix: [developer portal](https://developer.ncr.com/).
- Oracle: [integration onboarding](https://www.oracle.com/europe/food-beverage/restaurant-pos-systems/pos-integrations/partners/),
  [current STS Gen 2 guide](https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/introduction.html),
  [version-specific configuration](https://docs.oracle.com/cd/F32325_01/doc.192/f32328/c_web_service.htm).
- PAR: [integration process](https://developers.partech.com/docs/dev-portal-developer-resources/welcome),
  [POS APIs](https://developers.partech.com/docs/parpos-cloud-apis/),
  [Ordering changes](https://developers.partech.com/docs/ordering-api/api-changelog).
- Saipos: [platform](https://saipos.com/),
  [Data API scope](https://saipos-data-api.readme.io/reference/introducao).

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

**Current result: not passed.** Unit and mocked HTTP tests are engineering
evidence, not a substitute for these external acceptance steps. No production
claim is allowed solely because the provider appears in the registry.

## Next work

First provision the Square application/test seller and development configuration,
rehearse the migration, then execute and record credentialed acceptance. Finish
Square's supported operational scope and production worker before its release.
While access is being obtained, request the other providers' product-specific
documentation, sandbox and partnership approvals. Implement and accept each
connector against those actual contracts; do not invent endpoints or generic
merchant URL/token workarounds.

## Measured local checks

2026-11-24, Surface critical mode: the initial six-file POS suite passed 108 tests
in 6.65 seconds; existing owned order/payment regressions passed 31 tests in
3.99 seconds. Additional route, empty-ingredient and shared-source regression
checks were added afterward. Core POS TypeScript check and scoped ESLint passed
(zero errors; three pre-existing warnings in the surrounding components). No local server,
full application build, Docker or production changes were performed. See the
Journal entry for final check counts and external acceptance status.
