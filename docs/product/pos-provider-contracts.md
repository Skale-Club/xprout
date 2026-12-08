# POS provider contracts

Reviewed 2026-11-24 for U.S. launch. This dossier covers direct PAR POS Cloud
REST (formerly Brink) and NCR Voyix Aloha. These findings come from published
contracts and setup documentation. Credentialed API requests and operational
acceptance are pending for both. See [provider access](pos-provider-access.md)
and [integration status](pos-integrations.md).

The PAR Sandbox adapter implements the published catalog, quote, create and
scoped-read sequence for one provisioned APIINT location. Credentialed
acceptance remains pending. NCR has published Aloha product and site
requirements. Each Aloha edition still needs its own ordering API contract.

## PAR POS Cloud REST

PAR publishes [Order](https://developers.partech.com/docs/parpos-cloud-apis/rest/orderservice/openapi.json),
[Settings](https://developers.partech.com/docs/parpos-cloud-apis/rest/settingsservice/openapi.json)
and [Data](https://developers.partech.com/docs/parpos-cloud-apis/rest/dataservice/openapi.json)
OpenAPI 3.1.1 documents. All three specify `https://apiint.api.parpos.com` and
their respective service prefixes `/order`, `/settings` and `/data`. This is the
Cloud REST contract. The In-Store register API, SOAP, PAR Ordering, PAR POS Next
and Punchh have separate integration directions or credentials.
[PAR's product API overview](https://developers.partech.com/docs/parpos-cloud-apis/)

### Authentication and location verification

Every REST request requires both `parpos-access-token` and
`parpos-location-token`. Request an APIINT access token authorized for the
isolated test location and a location token assigned to that location, plus
the least privilege for Settings read, Order calculate/create/read and the
Data reads needed for reconciliation and kitchen checks. The API specifications
describe 401 for invalid tokens and 403 when permission is absent; OAuth scopes
are not part of this contract. PAR identifies the location token as the
credential for a specific location and requires the account to be provisioned
for that location. [PAR authentication](https://developers.partech.com/docs/parpos-cloud-apis/soap)
and [support](https://developers.partech.com/docs/parpos-cloud-apis/soap/contactus).

`GET /settings/v1/options` returns location name, address, country and time
zone. It has no stable target location ID or ISO currency in the published
response. `EmployeeLocation.locationId` in Settings associates an employee
with a location and does not bind the current token to that location. The
quote and order responses also omit currency. The adapter binds requests
to an operator-provisioned APIINT test location. Require provider or store
attestation of the currency and pickup configuration before enabling it.
[Settings specification](https://developers.partech.com/docs/parpos-cloud-apis/rest/settingsservice/openapi.json)

| Test server variable | Value |
| --- | --- |
| `PAR_SANDBOX_CONFIRMED` | `true` after the operator verifies APIINT provisioning. |
| `PAR_SANDBOX_LOCATION_TOKEN_SHA256` | Lowercase SHA-256 hex of the exact location token. |
| `PAR_SANDBOX_LOCATION_NAME` | Exact test location name returned by PAR Settings. |
| `PAR_SANDBOX_CURRENCY` | `USD` or `CAD`, as attested for the assigned test location. |

The connection uses encrypted JSON containing `accessToken`, `locationToken`,
`menuId` and `destinationId`. Enter the location-token fingerprint as the
location ID when setting up the Xprout connection. The adapter compares it to
the server pin and to the token's calculated fingerprint before any request.
It then checks the remote name, online ordering menu and active non-delivery
destination. The operator confirms that the destination is for pickup.
The fingerprint occupies both Xprout connection identifier fields and changes
on token rotation. The returned currency is from the operator attestation.
The adapter targets the exact `apiint.api.parpos.com` origin and blocks
production.

### Order and catalog operations

| Purpose | Method and path | Contract |
| --- | --- | --- |
| Menu membership | `GET /settings/v1/online-ordering-menu-options`, `GET /settings/v1/menus/{id}` | Main `onlineOrderingMenuId` and alternate menus. Read the assigned menu and require its returned `id` to match. `categories[].items[]` distinguishes the menu entry `id` from underlying POS `itemId`. |
| Item validation | `GET /settings/v1/items?itemIds=…`, `GET /order/v1/items-unavailability?destinationId=…` | Up to 100 IDs per request. Only a normal, active, fixed-price revenue item without options, applicable modifiers, or composites fits the initial flow. `priceMethod=0` uses the menu price; `1` uses the item price. `modifierMethod` determines whether menu or item modifier groups apply. The adapter hashes the eligible catalog for mappings and rereads it before quoting. |
| Destination | `GET /settings/v1/destinations` | Check the assigned numeric `destinationId` exists, is active and has `isDelivery=false`. A non-delivery destination alone does not establish pickup. Request the actual approved pickup destination and any required section or lane from PAR. |
| Quote | `POST /order/v1/orders/calculate` | Read-only calculation returns `data` containing order, decimal-unit amounts and entries. Submit `options.calculateItemPrice=true` and `order` with `destinationId`, stable `name` and `items`. Each applicable item includes POS `itemId`, `menuItemId`, own `id`, `destinationId` and `quantity`. Compare the total and the returned item multiset with the frozen payload. |
| Create | `POST /order/v1/orders` | Same pricing options and order body, plus `suppressConfirmationEmail=true`. Successful 201 returns `data.id` (UUID) and `data.legacyId` (int64). Exclude customer/contact information, payment details, custom price overrides, discounts and tips from the initial integration. |
| Read | `GET /order/v1/orders/{id}` | Accepts the int64 legacy ID for an open order on the current business date. Returns `id`, `name`, `destinationId`, `total`, `entries[]`, `isClosed`, `isSent` and payment entries. Reject unsafe JSON numeric IDs or use a lossless representation. Keep the usable external ID as a decimal string in Xprout. |
| Later read and recovery | `GET /data/v1/location/current-business-date`, `GET /data/v1/orders?businessDate=…&excludeOpenOrders=false` | Data can return open and closed orders for one business date. `modifiedTime` is optional and compared against register time. There is no documented order-name filter or pagination. Prefer explicit remote ID reconciliation. Bound any Data scans and fail closed on multiple matches or response limits. |

The money fields are decimal numbers or numeric strings, with price examples
such as `7.5`. The adapter converts exactly to minor units under the
provisioned currency and rejects values that require rounding.
The published examples use PascalCase
for most fields (`Data`, `LegacyId`, `DestinationId`) and lower-case `type`
for the discriminator (`OrderItem`). Schema properties use camelCase.
The adapter accepts both documented casing conventions and rejects colliding
aliases. `OrderEntryOrderItem` exposes item ID, line ID and denominator. The
adapter sends one line per unit with a distinct line ID and `quantity=1`, then
requires Calculate and Get to return each unit as a distinct line. The receipt
identifies the underlying POS item. Confirm exact line and name round-trip
in APIINT before credentialed acceptance.
[Order specification](https://developers.partech.com/docs/parpos-cloud-apis/rest/orderservice/openapi.json),
[Settings specification](https://developers.partech.com/docs/parpos-cloud-apis/rest/settingsservice/openapi.json),
[Data specification](https://developers.partech.com/docs/parpos-cloud-apis/rest/dataservice/openapi.json).

### Recovery, kitchen and tender

`NewOrder.name` is caller supplied and returned in Order and Data readback.
The adapter sends `Xprout <local-order-uuid>` in full and requires an exact
match on readback. No uniqueness, idempotency key, or lookup
by external reference is documented. `additionalData` is available on create,
but the Order read model does not echo it as order correlation evidence. A
504, an absent record, or a failed readback must not authorize another create.
Freeze the attempt and reconcile by matching remote legacy ID, exact name,
pickup destination, item multiset and total under the same scoped connection.
[Order specification](https://developers.partech.com/docs/parpos-cloud-apis/rest/orderservice/openapi.json)
and [Data specification](https://developers.partech.com/docs/parpos-cloud-apis/rest/dataservice/openapi.json).

PAR separates server acceptance from register and kitchen delivery. Its
support notes describe a setting that allows successful submission when the
primary register is offline. Order readback `isSent` reports a send to the
kitchen. The adapter exposes that flag separately from open order acceptance.
Data readback `firstSendTime` and
`GET /data/v1/kitchen/order-bump-times?businessDate=…` provide distinct
operational evidence. Bumps include `orderId`, `kitchenQueueId` and
`bumpTime`; confirm which test queue means prepared or completed.
`POST /order/v1/orders/{id}/send-to-kitchen` is a separate mutation and the
Cloud REST specs do not document its idempotency. None of the three Cloud REST
specifications publishes a signature contract for inbound webhooks. Use
authenticated reads for the initial status flow. [PAR support FAQ](https://brinkapiportal.parpos.com/bestpracticeandfaqs),
[Order specification](https://developers.partech.com/docs/parpos-cloud-apis/rest/orderservice/openapi.json),
[Data specification](https://developers.partech.com/docs/parpos-cloud-apis/rest/dataservice/openapi.json).

`GET /settings/v1/tenders` discovers configured tenders. The Order Service
has an external-payment subtype and `POST /order/v1/orders/{id}/add-payment`
with tender ID, amount, tip and reference details. Obtain a designated
non-charging test tender and a documented duplicate/recovery procedure
before implementing that mutation. The initial order flow uses no payment
operations. [Order specification](https://developers.partech.com/docs/parpos-cloud-apis/rest/orderservice/openapi.json)
and [Settings specification](https://developers.partech.com/docs/parpos-cloud-apis/rest/settingsservice/openapi.json).

## NCR Voyix Aloha

### Aloha Cloud

The Cloud installation guide confirms the restaurant's Back Office client ID
and client secret are required for third-party online ordering. The test store
must enable Takeout/Delivery. Assign the takeout printer and item kitchen
routing. Back Office places accepted online orders into the Phone/Drive Thru
queue, and the POS prints a chit when the order arrives. These are operator
setup and behavior documents. The exact online-ordering token exchange,
base URL, location/currency proof, catalog, noncommitting quote, create,
readback, reference uniqueness and callback signature are still required from
NCR for this product. [Cloud configuration](https://docs.ncrvoyix.com/restaurant/aloha-cloud/implementing/settings/configuring_online_ordering)
and [Cloud order flow](https://docs.ncrvoyix.com/restaurant/aloha-cloud/using/understanding_the_online_ordering_flow).

### Installed Aloha POS with Aloha Takeout and BSL

The installed path uses Aloha Takeout (ATO) with the Business Services Layer
(BSL), also called BSP in older documentation. NCR identifies BSL Order,
Notification, Authentication, Item Availability, Fulfillment Time and Delivery
services. Provision the BSL organization and Enterprise Unit ID (EUID) for the
assigned POS test site. Confirm supported POS, Takeout and Configuration Center
versions, POS registration for COM, pickup order mode, and the store's ATO
integration and workstation routing. The merchant Above Store activation
form applies to an identified restaurant site and asks for actual POS,
Configuration Center and Takeout versions. [ATO and BSL integration](https://docs.ncrvoyix.com/restaurant/aloha-takeout/integrating/integrating_ato_and_bsl/integrating_ato_and_bsl),
[ATO provisioning](https://docs.ncrvoyix.com/restaurant/aloha-takeout/integrating/integrating_ato_and_bsl/provisioning_ato_for_use_with_bsl)
and [merchant activation](https://www.ncr.com/about/vendor-integration).

Official sample repositories show NCR platform authentication and API
examples. The hospitality sample describes the outbound HMAC scheme and uses
Sites and Menu. The retail demo uses a generic platform Order service. Neither
establishes the product-specific calculation/submit contract or proves that a
record created by the generic Order API injects an unpaid pickup check into
Aloha. Similarly, Aloha Online Ordering's reference-number lookup for
multi-lane drive-thru is not evidence of retry safety for Cloud or ATO/BSL.
[Hospitality sample](https://github.com/NCRVoyix-Corporation/sample-app-burgers),
[retail demo](https://github.com/NCRVoyix-Corporation/ncr-retail-demo)
and [ATO virtual kitchen](https://docs.ncrvoyix.com/restaurant/aloha-takeout/implementing/virtual_kitchen/using_virtual_kitchen).

Request the supported ordering OpenAPI for the selected edition, assigned
test origin and credentials, location proof/currency, catalog and item
availability, POS-calculated quote, pickup order creation, remote identifier,
correlation and timeout-safe readback. For outside payments request an approved
test mapping from BSL into the POS tender and instructions for verifying the
posted amount. ATO queue arrival and kitchen operation need independent test
evidence. Provider API request signing does not define callback verification.
Request the Notification signature header, signed bytes, key lifecycle, replay
handling and test vectors, or a supported authenticated status read.
[Developer Experience](https://developer.ncrvoyix.com/),
[NCR technology partner program](https://company.ncrvoyix.com/about/become-a-partner)
and [BSL payment configuration](https://docs.ncrvoyix.com/restaurant/aloha-takeout/integrating/integrating_ato_and_bsl/configuring_payment_methods_for_use_with_bsl_ordering).
