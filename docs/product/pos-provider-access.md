# POS provider access and application drafts

Public access paths reviewed on 2026-11-24 for the seven North American POS
provider families in the U.S. launch. Square's Sandbox developer application
and test seller are configured. Clover's U.S. Sandbox private Web app is
installed on the test merchant. Commercial approvals and live merchant
activation remain pending.

## Immediate verification and access

1. Finish Square's guided OAuth, browser setup and recovery checks using the
   existing Sandbox account. Verify kitchen and worker behavior before release.
2. Obtain commercial U.S. Toast ordering-partner access and Sandbox resources.
3. Register the HTTPS development site and callback for the implemented Clover
   OAuth flow. Verify the test merchant's linked take-out type and run
   credentialed checks. The approved private app, 2FA and USD 5.00 fixture
   already exist. Direct merchant-token setup is still blocked by a repeated
   federated login redirect. [Clover OAuth setup](pos-clover-oauth.md)
4. Obtain Oracle Simphony Lab and PAR POS APIINT test resources for the existing
   adapters. For Lightspeed and NCR Voyix, request the missing provider
   contracts and test access before proceeding with implementation.

## Where to apply and what to request

| Provider | Official access path | Request for Xprout |
| --- | --- | --- |
| **Square** | Continue with the configured [Square Sandbox](https://developer.squareup.com/docs/devtools/sandbox/overview) developer application and test seller. [Xprout Square setup](pos-integrations.md#configure-the-square-development-environment). | Use the registered redirect URI and existing permission set. Verify the full browser OAuth flow, location selection, credential refresh and revocation, durable order recovery and kitchen/printer routing. [Square OAuth](https://developer.squareup.com/docs/oauth-api/overview), [Orders visibility](https://developer.squareup.com/docs/orders-api/create-orders). |
| **Clover Platform** | The U.S. Sandbox private Web app `Xprout` is installed on the test merchant under FREE, with owner-approved Merchant Read, Inventory Read, and Orders Read and Write. 2FA is on. The owner rotated the app secret, and the App ID and rotated secret were stored and verified in the ignored, owner-linked local configuration. Direct merchant access token issuance remains blocked by a federated login loop. Private app link distribution requires Clover production approval. The app approval freeze runs November 10, 2026 through January 3, 2027. [Global Developer Dashboard](https://www.clover.com/global-developer-home), [test install](https://docs.clover.com/dev/docs/gdp-install-your-app-to-a-test-merchant), [test token](https://docs.clover.com/dev/docs/merchant-id-and-api-token-for-development), [private app review](https://docs.clover.com/dev/docs/gdp-work-with-private-apps), [code freeze](https://docs.clover.com/dev/docs/announcing-2026-clover-code-freeze). | The expiring OAuth routes and single-use refresh are implemented and tested with mocks. Register the HTTPS site, Alternate Launch Path and callback, verify an active `TAKE-OUT-TYPE`, then run the real OAuth and atomic-order acceptance flows. External-tender approval and printer/KDS verification remain open. The semi-integration intake requires Clover processing. Confirm Platform external-tender bookkeeping for the intended region and commercial program. [Xprout OAuth setup](pos-clover-oauth.md), [permissions](https://docs.clover.com/dev/docs/permissions), [atomic orders](https://docs.clover.com/dev/reference/ordercreateatomicorder), [external tender](https://docs.clover.com/dev/reference/ordercreatepaymentfororder), [printing](https://docs.clover.com/dev/docs/printing-orders-rest-api), [semi-integration intake](https://docs.clover.com/dev/docs/application). |
| **Toast** | Use the [commercial integration partner application](https://pos.toasttab.com/partners/integration-partner-application). An authorized representative reviews and accepts the [API Documentation License Agreement](https://pos.toasttab.com/api-documentation-license-agreement), then completes the application received by email. The public application asks for evidence of mutual customer demand where available. The published partner process places the alpha restaurant and beta locations after certification. The custom integration route starts with a specific Toast customer's account representative. [Partner milestones](https://doc.toasttab.com/doc/devguide/integrationDevProcess.html), [custom integration](https://doc.toasttab.com/doc/devguide/apiCustomIntegrationOverview.html). | Request a sandbox API hostname, machine client, ordering channel and naming authority, test restaurant GUID, sample menu, takeout dining option, and an auto-firing/KDS validation configuration. Request `restaurants:read`, `config:read`, `orders.orders:write`, `orders:read` and `orders.channel:read`. Commercial ordering partners use Menus V3 with `menus.channel:read`. The Xprout custom-access sandbox adapter uses Menus V2 and needs `menus:read`. Ask which alternate tender is approved for externally paid orders and which additional scope and certification it requires. [Scopes](https://doc.toasttab.com/doc/devguide/apiScopes.html), [sandbox](https://doc.toasttab.com/doc/devguide/apiEnvironmentsCustomIntegrations.html), [alternate payments](https://doc.toasttab.com/doc/devguide/apiCreatingAnOrderWithPaymentInformation.html). |
| **Lightspeed Restaurant K-Series** | Submit the [integration partner form](https://www.lightspeedhq.com/uk/partners/integrate/#become-a-partner) and state K-Series explicitly. The generic link in the K-Series docs redirects to the [partner program landing page](https://www.lightspeedhq.com/partners/). Approved partners register in the [demo Developer Portal](https://developer-portal.lsk-demo.app/). Request portal access, then request an API client and, separately, a demo account through **Create new business**. An existing merchant can contact its Account Manager for merchant-specific access. [API access](https://api-portal.lsk.lightspeed.app/quick-start/intro), [portal approvals](https://api-portal.lsk.lightspeed.app/guides/tutorials/developer-portal). | Request an OAuth V2 demo client and `orders-api` scope, approved redirect URI, demo business and location, online-ordering-enabled takeaway profile, menu, supported webhook verification, test tender and POS/KDS setup. Ask for direct evidence of retry/readback behavior using the unique `thirdPartyReference`. [Scopes](https://api-portal.lsk.lightspeed.app/quick-start/authentication/access-scopes), [OAuth V2](https://api-portal.lsk.lightspeed.app/guides/tutorials/authentication-tutorial), [online ordering](https://api-portal.lsk.lightspeed.app/guides/tutorials/online-ordering-basics). |
| **NCR Voyix Aloha** | Start with the [technology partner program](https://company.ncrvoyix.com/about/become-a-partner) and [current Developer Experience portal](https://developer.ncrvoyix.com/). The [merchant Above Store activation form](https://company.ncrvoyix.com/about/vendor-integration) asks for a restaurant contact, store details, versions and vendor. Use it when activating a specific site. Its version requirements apply to the form's above-store workflow. [Aloha Cloud](https://docs.ncrvoyix.com/restaurant/aloha-cloud/implementing/settings/configuring_online_ordering), [Aloha Takeout and BSL](https://docs.ncrvoyix.com/restaurant/aloha-takeout/integrating/integrating_ato_and_bsl/integrating_ato_and_bsl). | Ask for a test organization/site and the exact ordering API and credentials for Aloha Cloud or installed Aloha POS with Aloha Takeout/BSL. For Cloud, request the online-ordering contract corresponding to the Back Office client ID and secret and a takeout-enabled test site. For installed Aloha, request BSL Order, Notification, Authentication and Item Availability access, supported versions, site and COM prerequisites, order mode, generic prepaid tender and Aloha Kitchen routing. Confirm whether the portal's Test Drive includes the relevant Aloha product and POS write access. [Aloha Kitchen flow](https://docs.ncrvoyix.com/restaurant/aloha-takeout/implementing/virtual_kitchen/using_virtual_kitchen), [BSL tenders](https://docs.ncrvoyix.com/restaurant/aloha-takeout/integrating/integrating_ato_and_bsl/configuring_payment_methods_for_use_with_bsl_ordering). |
| **Oracle MICROS Simphony** | Enroll in [Oracle PartnerNetwork](https://www.oracle.com/partner/). Oracle's Simphony program says Cloud Build enrollment is optional. After OPN approval, use **Simphony Integrations Program inquiry** on the [official program page](https://www.oracle.com/europe/food-beverage/restaurant-pos-systems/pos-integrations/partners/), entering the OPN company ID and selecting STS Gen 2. Confirm temporary Cloud Lab terms and provisioning. [Inquiry](https://go.oracle.com/LP=111816), [Oracle lab description](https://www.oracle.com/apac/food-beverage/restaurant-pos-systems/pos-integrations/next-gen-api-for-restaurant-pos/). | The Sandbox adapter implements Menus V2 and calculator/create/readback for a training check. Request Cloud Lab authentication, organization/property/revenue center identifiers, sample menu, employee and pickup order type, and training-check permissions on a POS API workstation. Obtain KDS and tender configuration separately for later tests. [Xprout Simphony setup](pos-simphony.md), [STS Gen 2 endpoints](https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/rest-endpoints.html), [workstation setup](https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/5_enabling_simphony_transaction_services_for_workstations.html). |
| **PAR POS (Brink)** | [PAR POS API Support](https://developers.partech.com/docs/parpos-cloud-apis/soap/contactus), `api.support@partech.com`, is the intake destination for direct Cloud REST Order and Settings Services. Request an isolated test location on PAR's published APIINT environment. [PAR POS Cloud APIs](https://developers.partech.com/docs/parpos-cloud-apis/), [REST Order Service](https://developers.partech.com/docs/parpos-cloud-apis/rest/orderservice). | The adapter requires the issued credentials, pin of the location token, exact returned store name, and operator-attested currency. Ask for Settings/Order permissions, menu and pickup destination IDs, quote/create/readback fixtures and timeout recovery guidance. Confirm exact reference and line readback. [PAR provider contract](pos-provider-contracts.md#par-pos-cloud-rest) |

## Lightspeed K-Series verification gap

For Lightspeed K-Series, the [official OpenAPI](https://api-docs.lsk.lightspeed.app/source.json)
documents Trial at `https://api.trial.lsk.lightspeed.app`. To Go creation
(`POST /o/op/1/order/toGo`, OAuth scope `orders-api`) requires a unique
1–48 character `thirdPartyReference` and the `endpointId` of a registered
webhook. HTTP 200 returns only `{"status":"ok"}`, and duplicate references can
return 409.

`GET /o/op/1/order/accounts/{accountIdentifier}?businessLocationId=<id>`
uses `orders-api` and returns the scoped `apeAccountSnapshot`. It contains
the internal account ID, `currentAmount`, and `salesEntries` with SKU, quantity
and amounts. The response omits `thirdPartyReference`, currency and a location
ID. The schema describes `orderNote` as a printed docket note, with no
documented mapping to the snapshot's `name`. Entering an account ID manually
therefore cannot prove that the open check matches the frozen Xprout order.
The separate Financial API can find a receipt by reference when a receipt exists.

Ask Lightspeed for authenticated open-order lookup with correlation evidence
or a cryptographically signed callback contract with test vectors. The
published webhook configuration offers Basic Auth. [Online ordering tutorial](https://api-portal.lsk.lightspeed.app/guides/integration-guides/online-ordering/online-ordering-tutorial)

## Application drafts and status

The [five partner application drafts](pos-partner-applications.md) list the
verified business profile, provider-specific requests, and missing fields.
The PAR email to `api.support@partech.com` with subject “PAR POS Cloud REST
APIINT access for Xprout — Skale Club LLC” was sent with owner authorization.
Gmail readback confirmed the **SENT** label, subject, sender and recipient.
PAR's response and access provisioning are pending. The Toast, Lightspeed,
Oracle and NCR Voyix requests remain unsubmitted drafts.

## Deferred research: Saipos (Brazil)

Earlier research covered the Brazilian market. Saipos accreditation,
credentials, implementation and homologation are outside the U.S. launch.
The developer registration form was reviewed without submitting a registration.
It asked for the responsible person's name, CNPJ, phone, technical contact
details and a new password. Saipos documents a separate partner accreditation
and test store for incoming orders. [Orders API and accreditation](https://saipos-docs-order-api.readme.io/reference/introducao),
[Saipos Developer](https://developer.saipos.com/),
[partner support](https://intercom.help/parceiros-saipos/pt-BR).

- **Test store identity.** The public reference lists the same API origin
  for the order operations. The development guide supplies a test store and
  a store-specific `idPartner`. The authorization response exposes a token,
  with no documented store or environment field. Confirm the actual
  homologation origin and provisioned store identifiers through Saipos.
  The platform should pin the approved test store and keep the partner-wide
  authentication secret in platform configuration. Confirm the exact
  `Authorization` header format. The endpoint pages name the header, while
  the public OpenAPI defines an additional generic API key scheme.
  [Authentication](https://saipos-docs-order-api.readme.io/reference/token-autenticacao),
  [development guide](https://saipos-docs-order-api.readme.io/reference/guia-pratico-de-integra%C3%A7%C3%A3o).
- **Order acceptance and replay.** Saipos documents `POST /order` and the
  duplicate-import code `904` for an existing `order_id`. Its create examples
  leave the success and error response bodies unspecified. Request captured
  sandbox responses for success, duplicate and not-found, and confirm the
  uniqueness scope and safe lookup behavior after a timeout. The Balcão
  readback request takes `cod_store` and `order_id`. Its published example
  returns totals and items, with no echoed order/store identity or currency.
  [Create order](https://saipos-docs-order-api.readme.io/reference/criar-pedido),
  [readback](https://saipos-docs-order-api.readme.io/reference/consultar-pedido),
  [error codes](https://saipos-docs-order-api.readme.io/reference/codigos-de-erro).
- **Catalog and kitchen.** The catalog operation returns a short-lived
  download URL and the file uses `codigo_saipos` for product or modifier
  mappings. Confirm the test store's expected download origin and provide a
  redacted fixture. Order readback documents table/tab states. For takeout
  kitchen events, ask Saipos for the current webhook signing method and
  verification test vectors.
  [Catalog](https://saipos-docs-order-api.readme.io/reference/consultar-cardapio),
  [order events](https://saipos-docs-order-api.readme.io/reference/eventos-pedido).
