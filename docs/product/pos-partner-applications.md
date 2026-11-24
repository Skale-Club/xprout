# Xprout POS partner application drafts

The owner-approved PAR access inquiry was sent from `skale.club@gmail.com` to
`api.support@partech.com` on 2026-11-24 and read back with Gmail's `SENT` label.
Subject: `PAR POS Cloud REST APIINT access for Xprout — Skale Club LLC`.
The four other requests below remain unsubmitted drafts. No account
was created, paid membership purchased, or terms accepted for these requests.
The first integration scope is immediate pickup for U.S. restaurants using
synthetic data in vendor test environments.

## Business profile

| Field | Review value |
| --- | --- |
| Legal company name | Skale Club LLC |
| Company country and first launch market | United States |
| Business contact | Vanildo de Souza Jr |
| Business email | skale.club@gmail.com |
| Product and website | Xprout, a digital menu and ordering platform for restaurants. [Product website](https://xprout.app) |
| Pilot restaurant | No pilot selected |
| Legal address, phone, tax ID and company registration number | Not provided |
| Contact title or legal signatory, when required | Not provided |
| Oracle PartnerNetwork company ID | Not provided |
| Provider partner credentials and company IDs | Not provided |
| Customer counts, order volumes and certifications | Not provided |

Add this signature to text requests.

> Vanildo de Souza Jr · Skale Club LLC · United States
>
> skale.club@gmail.com · [Xprout](https://xprout.app)

## Toast commercial ordering partner

The current API Terms of Use page was opened on 2026-11-24. Its three-field
form is filled with the supplied business email, contact and legal company
name, but **I Agree has not been clicked**. The page is dated June 23, 2026.
Section 4.8 states insurance requirements: commercial general liability of
USD 1 million per occurrence / USD 2 million aggregate, professional liability
of USD 2 million per occurrence, and cyber liability of USD 5 million per
occurrence. The terms also contain arbitration provisions. Action-time owner
confirmation or clarification with Toast is pending; no coverage is asserted.
[Current terms](https://pos.toasttab.com/api-documentation-license-agreement)

**Subject** — U.S. ordering integration partner inquiry for Xprout

> Hello Toast Partnerships,
>
> Skale Club LLC is building a U.S. immediate-pickup integration for Xprout,
> our restaurant menu and ordering platform. We would like to apply for
> commercial ordering-partner access and develop against an isolated Toast
> Sandbox restaurant. We want to verify menu mapping, provider-calculated
> order totals, order creation, and readback using synthetic orders. We have
> not selected a pilot restaurant. Can you confirm the route for applicants at
> this stage, the evidence you require, and how to gain Sandbox access?

- Request the Toast Sandbox API origin, machine client, ordering channel and
  naming authority, test restaurant GUID, Menus V3 sample menu and takeout
  dining option GUID. Request `restaurants:read`, `config:read`,
  `menus.channel:read`, `orders.orders:write`, `orders:read` and
  `orders.channel:read` for the assigned environment.
  [Toast scopes](https://doc.toasttab.com/doc/devguide/apiScopes.html)
- Ask which pilot, mutual-demand and certification evidence Toast needs at
  each stage. The public intake starts with the API Documentation License
  Agreement. An authorized representative must review it before acceptance.
  [Commercial application](https://pos.toasttab.com/partners/integration-partner-application)
  · [Documentation agreement](https://pos.toasttab.com/api-documentation-license-agreement)
  · [Partner milestones](https://doc.toasttab.com/doc/devguide/integrationDevProcess.html)

## Lightspeed Restaurant K-Series

The U.S. partner form is prepared with the supplied contact/company details,
country United States, Build an integration, and Restaurant. It has not been
submitted. The phone number and authorization for the form's stated automated
call/SMS contact are pending owner input. The initial intake has no free-text
field for specifying K-Series; provide that detail in the follow-up.

**Subject** — K-Series U.S. integration and demo access for Xprout

> Hello Lightspeed Integration Partnerships,
>
> Skale Club LLC would like to build an immediate-pickup integration between
> Xprout and Lightspeed Restaurant K-Series for U.S. restaurants. Can you
> confirm the partner review process and provision, once approved, an OAuth
> V2 Trial client and a separate K-Series demo business? We need to verify
> that orders acknowledged by the API reach the assigned POS location and
> can be reconciled using a durable reference. We have not selected a pilot.

- Request OAuth V2 Demo access, an approved redirect URI and `orders-api`
  scope, plus a demo business, location, takeaway order profile and menu.
  Request an authenticated lookup by location and `thirdPartyReference`,
  or an official cryptographic callback signature contract with test
  vectors and an internal account ID for readback.
  [Scopes](https://api-portal.lsk.lightspeed.app/quick-start/authentication/access-scopes)
  · [K-Series OpenAPI](https://api-docs.lsk.lightspeed.app/source.json)
- Apply for K-Series partner access first. Approved partners request the
  API client and demo business separately in the Demo Developer Portal.
  [Integration partner form](https://www.lightspeedhq.com/partners/integrate/#form)
  · [Demo Developer Portal](https://developer-portal.lsk-demo.app/)
  · [Portal approval process](https://api-portal.lsk.lightspeed.app/guides/tutorials/developer-portal)

## Oracle MICROS Simphony STS Gen2 Cloud Lab

**Subject** — Oracle PartnerNetwork and Simphony STS Gen2 Cloud Lab for Xprout

> Hello Oracle Simphony Integrations,
>
> Skale Club LLC is preparing a U.S. immediate-pickup integration between
> Xprout and Simphony Transaction Services Gen2 Cloud. We would like guidance
> on Oracle PartnerNetwork enrollment and access to a nonproduction Cloud
> Lab. Our first validation will use synthetic orders to read the assigned
> menu, price and submit a training check, retrieve that check, and verify
> recovery after an uncertain response. We have not selected a pilot.
> Please confirm the applicable program, enrollment prerequisites and Lab
> provisioning process.

- Request the Cloud Lab API and OIDC origins, approved authentication setup,
  `orgShortName`, `locRef`, `rvcRef`, menu ID, test check employee and
  pickup order type. Ask for a configured POS API workstation and permission
  to use Menus V2, item availability, check calculator, create and readback.
  Confirm training check configuration and the limits of duplicate detection
  at the assigned workstation. [STS Gen2 endpoints](https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/rest-endpoints.html)
  · [Duplicate detection](https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/detect_dup_requests.html)
- The Simphony program inquiry follows OPN approval and asks for an OPN
  company ID. Confirm Lab duration, terms and any membership fees with Oracle
  before proceeding. [Oracle PartnerNetwork](https://www.oracle.com/partner/)
  · [Simphony integration program](https://www.oracle.com/europe/food-beverage/restaurant-pos-systems/pos-integrations/partners/)
  · [Simphony inquiry](https://go.oracle.com/LP=111816)

## PAR POS Cloud REST APIINT

**Subject** — PAR POS Cloud REST APIINT access for Xprout

> Hello PAR POS API Support,
>
> Please route this inquiry to the PAR POS Cloud REST integration team.
> Skale Club LLC is building an immediate-pickup flow for U.S. restaurants
> in Xprout. We would like an isolated APIINT location for the Order and
> Settings REST services and scoped Data Service reads. Our initial check
> covers catalog mapping, a noncommitting quote, one order submission, and
> readback by legacy order ID. Could you share the partner intake, test
> provisioning and certification requirements? No pilot has been selected.

- Request an APIINT access token provisioned for the test location, its
  location token through a secure delivery channel, the exact Settings
  location name, USD currency attestation, test menu and pickup destination
  IDs, and approval to calculate, submit and read orders. Ask which Data
  reads are authorized for register and kitchen status.
  [Order Service](https://developers.partech.com/docs/parpos-cloud-apis/rest/orderservice)
  · [Settings Service](https://developers.partech.com/docs/parpos-cloud-apis/rest/settingsservice)
  · [Data Service](https://developers.partech.com/docs/parpos-cloud-apis/rest/dataservice)
- Confirm the exact order name and line ID round-trip, legacy ID format
  and the supported procedure after an ambiguous submit. Ask for REST-specific
  partner terms and any certification fixtures or review steps.
  [PAR POS API Support, api.support@partech.com](https://developers.partech.com/docs/parpos-cloud-apis/soap/contactus)

## NCR Voyix Aloha

**Subject** — Installed Aloha Takeout/BSL partner and test access for Xprout

> Hello NCR Voyix Technology Partnerships,
>
> Skale Club LLC would like to explore an immediate-pickup integration
> between Xprout and installed Aloha POS with Aloha Takeout and the Business
> Services Layer for U.S. restaurants. Please direct us to the integration
> program and a provisioned test site for evaluating menu, quote, submit,
> readback and ambiguous-order recovery. If Aloha Cloud has a separate
> third-party online-ordering program, could you also direct us to its
> contract and test provisioning process? No restaurant pilot has been selected.

- For installed Aloha, request the BSL organization, Enterprise Unit ID,
  test site, ordering authentication and endpoints for Order, Item
  Availability and Notification. Confirm supported Aloha POS, Takeout and
  Configuration Center versions, COM/site prerequisites, pickup order mode,
  and authenticated status readback or an official signed callback with test
  vectors. Ask whether Test Drive provides write access to the relevant Aloha
  product. [Technology partner intake](https://company.ncrvoyix.com/about/become-a-partner)
  · [Developer Experience](https://developer.ncrvoyix.com/)
  · [Aloha Takeout and BSL](https://docs.ncrvoyix.com/restaurant/aloha-takeout/integrating/integrating_ato_and_bsl/integrating_ato_and_bsl)
- For Aloha Cloud, request a separate takeout-enabled Sandbox and the
  ordering contract for the Back Office client ID and secret. The Above
  Store activation form asks for an identified restaurant, contact and
  installed product versions. Those fields can be completed when a site
  has been selected. [Aloha Cloud setup](https://docs.ncrvoyix.com/restaurant/aloha-cloud/implementing/settings/configuring_online_ordering)
  · [Above Store site activation](https://company.ncrvoyix.com/about/vendor-integration)
