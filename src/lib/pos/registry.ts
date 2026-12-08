import type { PosProvider } from './types'

export type PosGuide = {
  id: PosProvider; name: string; product: string; implementation: 'sandbox' | 'access_required';
  requirement: string; documents: Array<{ title: string; url: string }>;
  steps: string[]; limitations: string[];
}
/** Reviewed 2026-11-24. These are onboarding requirements, not compatibility claims. */
export const POS_GUIDES: readonly PosGuide[] = [
  { id: 'square', name: 'Square', product: 'Square Orders API', implementation: 'sandbox',
    requirement: 'A Square Developer account, Sandbox seller access token and Sandbox location ID.',
    documents: [
      { title: 'Set up Square Sandbox', url: 'https://developer.squareup.com/docs/devtools/sandbox/overview' },
      { title: 'Orders API', url: 'https://developer.squareup.com/docs/orders-api/what-it-does' },
    ],
    steps: [
      'Ask your Xprout administrator to enable Square for this restaurant.',
      'Open the Square Developer Console, create an application and switch to Sandbox. Create a test seller and sample catalog in its Sandbox Dashboard.',
      'Open the intended test seller’s Sandbox Dashboard in this browser. Ask the platform administrator to configure the Xprout Sandbox application and exact callback address.',
      'Choose Authorize with Square Sandbox, approve access and select the restaurant location. Xprout verifies the seller and location and stores the authorization encrypted.',
      'Load the Sandbox catalog and match the products to Xprout’s development menu. Place a simple pickup order in Xprout and check its external order ID and returned status here.',
      'Use Record synthetic Sandbox payment to test external-payment recording without charging a card. Then use Refresh status. Kitchen delivery, modifiers, cancellation and failure-recovery acceptance are still required before production.',
    ],
    limitations: ['Sandbox only. Production connections are not enabled.', 'An unpaid API order is not proof of payment or kitchen delivery.', 'Full browser authorization and physical kitchen/printer acceptance are pending.'],
  },
  { id: 'toast', name: 'Toast', product: 'Toast Menus v3 (ordering partners) / v2 (custom) and Orders v2', implementation: 'sandbox',
    requirement: 'Toast-issued ordering credentials, Sandbox host/restaurant, naming authority and takeout dining option. Standard analytics access cannot write orders.',
    documents: [
      { title: 'Partnership and certification', url: 'https://doc.toasttab.com/doc/devguide/integrationDevProcess.html' },
      { title: 'API permissions', url: 'https://dev.toasttab.com/doc/devguide/apiOverview.html' },
      { title: 'Customer-specific custom integration', url: 'https://doc.toasttab.com/doc/devguide/apiCustomIntegrationOverview.html' },
      { title: 'Commercial integration application', url: 'https://pos.toasttab.com/partners/integration-partner-application' },
      { title: 'Order timeout recovery', url: 'https://dev.toasttab.com/doc/devguide/apiHandlingRequestTimeouts.html' },
    ],
    steps: ['For a generally available integration, apply to become a Toast integration partner. A customer-specific custom integration is a separate path through that restaurant’s Toast representative.', 'Obtain the approved ordering scopes, application client ID/secret, test restaurant GUID, naming authority and TAKE_OUT dining option GUID. A standard analytics account is insufficient.', 'Have the platform administrator configure the exact Toast-issued Sandbox host and permit only that test host in development egress. Have an authorized developer assist with entering the issued credential configuration below; never send it in chat.', 'Load the permitted Sandbox menu, match simple fixed-price products and submit an immediate pickup test order. The connector quotes the order first and refuses mismatched totals.', 'Refresh status and distinguish NEEDS_APPROVAL from selections SENT or READY. Complete payment, cancellation, kitchen and provider certification before live use; Toast’s commercial process includes alpha and beta restaurants.'],
    limitations: ['Sandbox adapter implemented; credentialed Toast acceptance and certification are pending.', 'Standalone synthetic payment is not implemented. Submitted orders are not proof of payment or kitchen delivery.', 'A customer-specific custom integration does not authorize distribution to other merchants.'],
  },
  { id: 'clover', name: 'Clover', product: 'Clover Platform Orders API (North American Sandbox)', implementation: 'sandbox',
    requirement: 'Platform-configured Clover Sandbox application and HTTPS callback, test merchant with a linked take-out type, and confirmed program eligibility.',
    documents: [
      { title: 'Orders integration', url: 'https://docs.clover.com/dev/docs/create-an-atomic-order' },
      { title: 'Payment program requirements', url: 'https://docs.clover.com/dev/docs/application' },
    ],
    steps: ['Ask the platform administrator to enable Clover for this restaurant and configure the North American Xprout Sandbox application and exact HTTPS callback.', 'Have your POS administrator configure an active order type linked to TAKE-OUT-TYPE and simple fixed-price test inventory. Open the intended test merchant dashboard.', 'Choose Authorize with Clover Sandbox and approve Merchant read, Inventory read and Orders read/write. Xprout checks the merchant, currency and pickup configuration and encrypts the connection for this restaurant.', 'Load the Sandbox catalog, match products and exact prices, then submit one pending pickup test order. Xprout quotes and validates the amount before creating the order once.', 'If an attempt is uncertain, locate the order by its Xprout reference in Clover and enter its existing ID for read-only verification. No new order is created.', 'Refresh status and complete real payment, kitchen and authorization acceptance. An uncertain token renewal requires reconnecting. Disconnect removes the local authorization; remove the app in Clover separately to withdraw provider-side access.'],
    limitations: ['Sandbox adapter implemented; credentialed and operational acceptance are pending.', 'Paid or progressed Xprout orders are blocked until the payment integration is verified. Synthetic payment and kitchen firing are not implemented.', 'An uncertain send requires read-only reconciliation. No automatic second creation or uncertainty reset is available.', 'Production developer/app approval remains separate, including for private-app distribution.'],
  },
  { id: 'lightspeed', name: 'Lightspeed Restaurant', product: 'Restaurant K-Series (other series require separate adapters)', implementation: 'access_required',
    requirement: 'Approved K-Series partner access and a demo account. Identify the exact Restaurant series first.',
    documents: [
      { title: 'API access', url: 'https://api-portal.lsk.lightspeed.app/quick-start/intro' },
      { title: 'Online ordering tutorial', url: 'https://api-portal.lsk.lightspeed.app/guides/tutorials/online-ordering-basics' },
    ],
    steps: ['Confirm the restaurant uses K-Series; an L-Series or retail connection is a different integration.', 'Apply for partner access and request a demo account and API client.', 'Configure OAuth authorization and the permitted business location, order profile and payment method.', 'After implementation, authorize the restaurant and test the specific dine-in or to-go flow, modifiers, payment and order status.'],
    limitations: ['Connector not implemented; API access and demo account are pending.', 'A custom app for one merchant does not authorize distribution to other merchants.'],
  },
  { id: 'aloha', name: 'Aloha / NCR Voyix', product: 'Exact Aloha product and API family must be identified', implementation: 'access_required',
    requirement: 'NCR Voyix partner onboarding and documentation for the restaurant’s actual Aloha edition.',
    documents: [{ title: 'NCR Voyix developer portal', url: 'https://developer.ncrvoyix.com/' }],
    steps: ['Identify Aloha Cloud versus the restaurant’s installed Aloha product and version.', 'Ask NCR Voyix to confirm the applicable API, integration prerequisites and test environment.', 'Obtain the approved ordering contract and confirm store, menu, tender and kitchen-routing configuration.', 'Implement and certify against that exact product before the restaurant authorization and acceptance test.'],
    limitations: ['Connector not implemented; product-specific API contract and access are pending.', 'Aloha Cloud and installed Aloha are not interchangeable integrations.'],
  },
  { id: 'simphony', name: 'Oracle MICROS Simphony', product: 'Simphony Transaction Services Gen 2 Cloud Sandbox', implementation: 'sandbox',
    requirement: 'Oracle integration onboarding, an STS Gen 2 environment and configured organization/property/revenue center.',
    documents: [
      { title: 'Simphony integration program', url: 'https://www.oracle.com/europe/food-beverage/restaurant-pos-systems/pos-integrations/partners/' },
      { title: 'Transaction Services', url: 'https://docs.oracle.com/cd/F32325_01/doc.192/f32328/c_web_service.htm' },
      { title: 'Current STS Gen 2 API guide', url: 'https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/introduction.html' },
    ],
    steps: ['Complete Oracle integration onboarding and obtain an isolated North American STS Gen 2 Cloud Lab with organization, property, revenue center, menu and training employee references.', 'Have the platform operator configure the exact Oracle-issued lab origin and confirm it is nonproduction. An authorized developer provides the issued ID token and configuration; the restaurant does not choose an API host.', 'With the POS administrator, verify which order type represents immediate pickup and that the training employee and workstation are enabled. Use the location reference and revenue center separated by a colon when connecting.', 'Load and map simple, available fixed-price menu items without condiments or combos. Submit one pending training check; Xprout calculates and validates the amount before its single create.', 'For an uncertain attempt, locate its existing check reference in Simphony and use Verify existing order. This only reads the original check. Refresh status separately; complete actual token renewal, payment, operational kitchen and Oracle certification acceptance before launch.'],
    limitations: ['Sandbox adapter implemented; Oracle Lab credentials and live acceptance are pending.', 'Training checks only; no payments, taxes, discounts, condiments, combos or on-premises authentication.', 'Pickup mapping requires authorized POS administrator verification. Limited Oracle duplicate detection does not authorize retrying a create.', 'Kitchen preparation status is shown only when returned by Oracle; physical routing remains unverified.'],
  },
  { id: 'par', name: 'PAR POS', product: 'PAR POS Cloud REST Order/Settings (APIINT)', implementation: 'sandbox',
    requirement: 'PAR POS API access and an assigned integration location. Confirm direct POS versus PAR Ordering with the POS API team.',
    documents: [
      { title: 'PAR POS API access and support', url: 'https://developers.partech.com/docs/parpos-cloud-apis/soap/contactus' },
      { title: 'POS Cloud APIs', url: 'https://developers.partech.com/docs/parpos-cloud-apis/' },
      { title: 'POS REST Order Service', url: 'https://developers.partech.com/docs/parpos-cloud-apis/rest/orderservice' },
      { title: 'Ordering API changes', url: 'https://developers.partech.com/docs/ordering-api/api-changelog' },
    ],
    steps: ['Request direct PAR POS Cloud REST APIINT access and an isolated location from the PAR POS API team. PAR Ordering, Punchh and legacy SOAP are different products.', 'Have the platform operator confirm the test location, currency and pickup destination with PAR or its POS administrator. The API does not return currency, so this test connector requires an explicit server configuration and location-token fingerprint.', 'An authorized developer enters the issued access/location tokens, online menu and destination configuration. The location field is the approved token fingerprint. Xprout checks that scope and the remote location name and online menu.', 'Load available fixed-price products without modifiers or combos, map exact prices and send one pending pickup test order. Xprout checks a calculated quote before its single create.', 'If the attempt is uncertain, locate the original PAR legacy order ID and choose Verify existing order. Verification only reads the frozen order. Complete actual line-identity/reference, payment, kitchen and partner acceptance before activation.'],
    limitations: ['Sandbox adapter implemented for an operator-provisioned APIINT test store; credentialed acceptance is pending.', 'Currency is operator-attested, not reported by the API. The connection ID is a local scope fingerprint, not a PAR location ID.', 'No payment or send-to-kitchen mutation is implemented. Returned isSent is a provider flag, not physical kitchen verification.', 'Exact line IDs and full order-name echo must pass real APIINT acceptance; ambiguous creates cannot be retried.'],
  },
]
export function guideFor(provider: PosProvider): PosGuide { return POS_GUIDES.find(guide => guide.id === provider)! }
