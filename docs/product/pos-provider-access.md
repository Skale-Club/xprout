# POS provider access and application drafts

Public access paths reviewed on 2026-11-24. This packet is ready for owner
review. Requests, accounts, agreements, credentials, and live merchant
activation remain pending.

## Where to apply and what to request

| Provider | Official access path | Request for Xprout |
| --- | --- | --- |
| **Clover Platform** | Use the [global developer signup](https://www.clover.com/global-developer-home/public/create-account). Verify email, choose the target region and set up MFA. In the default Sandbox environment, create a Web app, configure permissions, and install it to a test merchant. A merchant-specific test token is available for direct API tests. Production developer and app review are separate. The product-specific [semi-integration intake](https://docs.clover.com/dev/docs/application) links its own [Partner Intake form](https://docs.google.com/forms/d/e/1FAIpQLScqVag3CLyb04hvAuqpBjSxjRiFZGKZxS9CPWtDfz8VGh6X5w/viewform). [Global account](https://docs.clover.com/dev/docs/gdp-create-global-developer-account), [test install](https://docs.clover.com/dev/docs/gdp-install-your-app-to-a-test-merchant), [test token](https://docs.clover.com/dev/docs/merchant-id-and-api-token-for-development), [production approval](https://docs.clover.com/dev/docs/submit-global-developer-account-for-approval). | Sandbox merchant with sample inventory and linked modifiers, takeout order type, OAuth installation, merchant and inventory reads, order read/write, and the permissions required to read and record approved external tenders. Ask Clover for the documented recovery contract after an ambiguous atomic create, App Market eligibility for bookkeeping of a payment already collected elsewhere, and a printer/KDS verification setup. The semi-integration intake requires Clover processing. The Platform API separately documents recording an external tender for bookkeeping. Confirm regional and commercial permission for the proposed flow. [Permissions](https://docs.clover.com/dev/docs/permissions), [atomic orders](https://docs.clover.com/dev/reference/ordercreateatomicorder), [external tender](https://docs.clover.com/dev/reference/ordercreatepaymentfororder), [printing](https://docs.clover.com/dev/docs/printing-orders-rest-api). |
| **Toast** | Use the [commercial integration partner application](https://pos.toasttab.com/partners/integration-partner-application). An authorized representative reviews and accepts the [API Documentation License Agreement](https://pos.toasttab.com/api-documentation-license-agreement), then completes the application received by email. The public application asks for evidence of mutual customer demand where available. The published partner process places the alpha restaurant and beta locations after certification. The custom integration route starts with a specific Toast customer's account representative. [Partner milestones](https://doc.toasttab.com/doc/devguide/integrationDevProcess.html), [custom integration](https://doc.toasttab.com/doc/devguide/apiCustomIntegrationOverview.html). | Request a sandbox API hostname, machine client, ordering channel and naming authority, test restaurant GUID, sample menu, takeout dining option, and an auto-firing/KDS validation configuration. Request `restaurants:read`, `config:read`, `orders.orders:write`, `orders:read` and `orders.channel:read`. Commercial ordering partners use Menus V3 with `menus.channel:read`. The Xprout custom-access sandbox adapter uses Menus V2 and needs `menus:read`. Ask which alternate tender is approved for externally paid orders and which additional scope and certification it requires. [Scopes](https://doc.toasttab.com/doc/devguide/apiScopes.html), [sandbox](https://doc.toasttab.com/doc/devguide/apiEnvironmentsCustomIntegrations.html), [alternate payments](https://doc.toasttab.com/doc/devguide/apiCreatingAnOrderWithPaymentInformation.html). |
| **Lightspeed Restaurant K-Series** | Submit the [integration partner form](https://www.lightspeedhq.com/uk/partners/integrate/#become-a-partner) and state K-Series explicitly. The generic link in the K-Series docs redirects to the [partner program landing page](https://www.lightspeedhq.com/partners/). Approved partners register in the [demo Developer Portal](https://developer-portal.lsk-demo.app/). Request portal access, then request an API client and, separately, a demo account through **Create new business**. An existing merchant can contact its Account Manager for merchant-specific access. [API access](https://api-portal.lsk.lightspeed.app/quick-start/intro), [portal approvals](https://api-portal.lsk.lightspeed.app/guides/tutorials/developer-portal). | Request an OAuth V2 demo client and `orders-api` scope, approved redirect URI, demo business and location, online-ordering-enabled takeaway profile, menu, supported webhook verification, test tender and POS/KDS setup. Ask for direct evidence of retry/readback behavior using the unique `thirdPartyReference`. [Scopes](https://api-portal.lsk.lightspeed.app/quick-start/authentication/access-scopes), [OAuth V2](https://api-portal.lsk.lightspeed.app/guides/tutorials/authentication-tutorial), [online ordering](https://api-portal.lsk.lightspeed.app/guides/tutorials/online-ordering-basics). |
| **NCR Voyix Aloha** | Start with the [technology partner program](https://company.ncrvoyix.com/about/become-a-partner) and [current Developer Experience portal](https://developer.ncrvoyix.com/). The [merchant Above Store activation form](https://company.ncrvoyix.com/about/vendor-integration) asks for a restaurant contact, store details, versions and vendor. Use it when activating a specific site. Its version requirements apply to the form's above-store workflow. [Aloha Cloud](https://docs.ncrvoyix.com/restaurant/aloha-cloud/implementing/settings/configuring_online_ordering), [Aloha Takeout and BSL](https://docs.ncrvoyix.com/restaurant/aloha-takeout/integrating/integrating_ato_and_bsl/integrating_ato_and_bsl). | Ask for a test organization/site and the exact ordering API and credentials for Aloha Cloud or installed Aloha POS with Aloha Takeout/BSL. For Cloud, request the online-ordering contract corresponding to the Back Office client ID and secret and a takeout-enabled test site. For installed Aloha, request BSL Order, Notification, Authentication and Item Availability access, supported versions, site and COM prerequisites, order mode, generic prepaid tender and Aloha Kitchen routing. Confirm whether the portal's Test Drive includes the relevant Aloha product and POS write access. [Aloha Kitchen flow](https://docs.ncrvoyix.com/restaurant/aloha-takeout/implementing/virtual_kitchen/using_virtual_kitchen), [BSL tenders](https://docs.ncrvoyix.com/restaurant/aloha-takeout/integrating/integrating_ato_and_bsl/configuring_payment_methods_for_use_with_bsl_ordering). |
| **Oracle MICROS Simphony** | Enroll in [Oracle PartnerNetwork](https://www.oracle.com/partner/). Oracle's Simphony program says Cloud Build enrollment is optional. After OPN approval, use **Simphony Integrations Program inquiry** on the [official program page](https://www.oracle.com/europe/food-beverage/restaurant-pos-systems/pos-integrations/partners/), entering the OPN company ID and selecting STS Gen 2. Oracle describes temporary Simphony Lab access for partner development. Confirm current lab terms and provisioning in the inquiry. [Inquiry](https://go.oracle.com/LP=111816), [Oracle lab description](https://www.oracle.com/apac/food-beverage/restaurant-pos-systems/pos-integrations/next-gen-api-for-restaurant-pos/). | Request a nonproduction STS Gen 2 Cloud Lab, the appropriate cloud authentication client, organization, property/location and revenue center identifiers, sample menus and condiments, test tender, permission to calculate/create/read checks, and a POS API workstation with KDS and notifications configured. Confirm supported Simphony and STS versions and the required guest-check retry evidence. [STS Gen 2 endpoints](https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/rest-endpoints.html), [workstation setup](https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/5_enabling_simphony_transaction_services_for_workstations.html). |
| **PAR POS (Brink)** | The [PAR POS Cloud APIs portal](https://developers.partech.com/docs/parpos-cloud-apis/) routes access requests to [PAR POS API Support](https://developers.partech.com/docs/parpos-cloud-apis/soap/contactus), `api.support@partech.com`. Specify the direct REST Order and Settings Services and ask Support to route the partner inquiry. PAR publishes a nonproduction REST Order Service APIINT endpoint. [REST Order Service](https://developers.partech.com/docs/parpos-cloud-apis/rest/orderservice). | Request REST APIINT credentials and an isolated PAR POS location. Ask for compatible Order and Settings Service permissions, test menu/pickup/tender IDs, register/KDS or kitchen status access, verification procedure and written timeout recovery rules. Ask which PAR POS partner terms and validation steps apply. PAR Ordering, POS Next and Punchh serve separate use cases. [PAR product API catalog](https://developers.partech.com/), [POS Next direction](https://developers.partech.com/docs/pos-next/apis/pos-next/tag/orders/post/posnext/order/submit). |
| **Saipos** | Accredit Xprout as an external sales channel in [Saipos Developer](https://developer.saipos.com/) using the [incoming Orders API instructions](https://saipos-docs-order-api.readme.io/reference/introducao). The documented registration provisions credentials and a test store. Use the [partner help center](https://intercom.help/parceiros-saipos/pt-BR) for support and homologation. [Practical guide](https://saipos-docs-order-api.readme.io/reference/guia-pratico-de-integra%C3%A7%C3%A3o), [homologation requirements](https://saipos-docs-order-api.readme.io/reference/criterios-de-homologacao). | Select the **Takeout/Balcão** module first. Obtain the test store ID, per-store `idPartner`, channel configuration, test item/modifier PDV codes, payment mappings and approved event webhook settings. Verify duplicate `order_id`, receipt/status reconciliation, support for online partner payments, and the restaurant's kitchen, cancellation and fiscal flow. The separately documented [Data API](https://saipos-data-api.readme.io/reference/introducao) queries recorded data. The [Logistics API](https://saipos-api-logistica.readme.io/reference/introducao) handles dispatch to delivery providers. |

## Application draft

For Lightspeed K-Series, the [official OpenAPI](https://api-docs.lsk.lightspeed.app/source.json)
documents Trial at `https://api.trial.lsk.lightspeed.app`, a unique 1–48 character
`thirdPartyReference`, duplicate `409`, and an API acknowledgement for To Go
creation. Acknowledgement is not POS acceptance. An open check read requires
the internal account identifier furnished in the success webhook; financial
receipt lookup does not guarantee an open pickup order. Request authenticated
lookup by location/reference or an official cryptographically signed callback
contract with test vectors. The published callback setup describes Basic Auth,
which does not satisfy Xprout's current cryptographic webhook signature contract.
Do not label a financial receipt or API acknowledgement as kitchen acceptance.

**Subject** — Xprout restaurant ordering integration and sandbox access

> Hello,
>
> Xprout by SkaleClub is a multi-tenant digital menu and ordering platform for
> restaurants. We are building a connection that lets an authorized restaurant
> link its POS location to Xprout, map its menu items, and send eligible orders
> to that location. We would like to start with immediate pickup and verify
> the order total, duplicate prevention, status readback and kitchen routing
> using a test restaurant.
>
> We are requesting access to the development environment and guidance on
> your approval and certification process. For payment handling, please
> confirm whether the approved integration can record an externally
> collected payment as a designated tender and how the POS should reconcile
> that payment. We plan to use synthetic customer, order and payment data for
> development and certification.
>
> Could you confirm the appropriate integration program, the permissions and
> test resources for this workflow, and the information you need for review?
> We can share a workflow walkthrough and validation plan during discovery.
>
> [Xprout product website](https://xprout.app)
>
> [Authorized contact name], [title]
> [Legal company name]
> [Business email] · [Phone]

Add the provider-specific request from the table. For Toast commercial intake,
describe customer demand only where verified. For inquiries about direct PAR POS
REST access, use **PAR POS Cloud REST Order Service and Settings Service** as the
product selection. For Saipos, use **API de Pedidos — canal de venda externo —
Takeout/Balcão** as the subject detail.

## Details to confirm before submission

The Saipos Developer registration form was observed directly on 2026-11-24.
Company brand, website, project description and Orders API / Takeout selection
are prepared. It requires the responsible person's full name, CNPJ, phone,
technical contact name/email/phone, and password plus confirmation before final
registration. The owner must enter private identifiers and the new password
directly. No registration was submitted. If the company has no Brazilian CNPJ,
request Saipos's supported foreign-company onboarding path; do not fabricate an
identifier. This is separate from approval of an integration or a live store.

| Field | Owner input required |
| --- | --- |
| Company | Legal entity name, country, business address and registration number when requested. SkaleClub is the supplied brand name. |
| Contacts | Authorized signatory and business contact names, titles, business emails and phone numbers. Designate a technical contact for Clover and any other form that requests one. |
| Markets and launch | Initial countries, restaurant segment, languages and realistic launch date. Clover's semi-integration intake asks for target regions, date and number of merchants using the software. |
| Demand and pilot | Verified customer or location count and any mutual-customer references authorized for disclosure. Confirm whether a specific restaurant wants to sponsor a pilot. |
| Provider account | Existing accounts or company identifiers. Oracle requires an approved OPN company ID. For NCR site activation, obtain the restaurant contact, location, versions and other site information from the restaurant. |
| Evidence | Approved privacy/support URLs, security answers, a synthetic walkthrough, and any provider-specific evidence requested. Supply actual certifications and contract status only. |

## Saipos Orders API evidence to request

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
