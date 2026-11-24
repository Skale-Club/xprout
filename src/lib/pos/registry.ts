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
    limitations: ['Sandbox only. Production connections are not enabled.', 'An unpaid API order is not proof of payment or kitchen delivery.', 'Credentialed Sandbox acceptance and physical kitchen/printer acceptance are pending.'],
  },
  { id: 'toast', name: 'Toast', product: 'Toast Menus and Orders APIs', implementation: 'access_required',
    requirement: 'Approved partner or custom integration with ordering scopes and a Toast sandbox restaurant.',
    documents: [
      { title: 'Partnership and certification', url: 'https://doc.toasttab.com/doc/devguide/integrationDevProcess.html' },
      { title: 'API permissions', url: 'https://dev.toasttab.com/doc/devguide/apiOverview.html' },
      { title: 'Order timeout recovery', url: 'https://dev.toasttab.com/doc/devguide/apiHandlingRequestTimeouts.html' },
    ],
    steps: ['Request Toast integration access. Standard API access is read-only and cannot submit orders.', 'Obtain the approved ordering scopes, sandbox credentials and restaurant identifier.', 'Configure menu groups, modifiers, dining options and payment methods from that restaurant’s actual configuration.', 'After the connector is implemented and certified, the restaurant authorizes Xprout in Toast Integrations and completes the guided order test.'],
    limitations: ['Connector not implemented; partner approval and sandbox access are pending.', 'Use a unique externalId and retrieve it after an ambiguous timeout before retrying.'],
  },
  { id: 'clover', name: 'Clover', product: 'Clover Platform Orders API', implementation: 'access_required',
    requirement: 'Clover developer application, test merchant and confirmed payment/program eligibility.',
    documents: [
      { title: 'Orders integration', url: 'https://docs.clover.com/dev/docs/create-an-atomic-order' },
      { title: 'Payment program requirements', url: 'https://docs.clover.com/dev/docs/application' },
    ],
    steps: ['Create a developer application and Sandbox merchant in the supported region.', 'Confirm the application program and payment processing rules with Clover before choosing the checkout flow.', 'Request merchant authorization for inventory, orders and the approved payment functions.', 'After implementation, verify atomic-order creation, payment, printer/KDS routing and retry behavior in the merchant environment.'],
    limitations: ['Connector not implemented; payment eligibility must be resolved first.', 'The integration program documentation requires Clover processing. Stripe compatibility is not assumed.', 'An order record alone does not prove printer or KDS delivery.'],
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
    documents: [{ title: 'NCR Voyix developer portal', url: 'https://developer.ncr.com/' }],
    steps: ['Identify Aloha Cloud versus the restaurant’s installed Aloha product and version.', 'Ask NCR Voyix to confirm the applicable API, integration prerequisites and test environment.', 'Obtain the approved ordering contract and confirm store, menu, tender and kitchen-routing configuration.', 'Implement and certify against that exact product before the restaurant authorization and acceptance test.'],
    limitations: ['Connector not implemented; product-specific API contract and access are pending.', 'Aloha Cloud and installed Aloha are not interchangeable integrations.'],
  },
  { id: 'simphony', name: 'Oracle MICROS Simphony', product: 'Simphony Transaction Services Gen 2', implementation: 'access_required',
    requirement: 'Oracle integration onboarding, an STS Gen 2 environment and configured organization/property/revenue center.',
    documents: [
      { title: 'Simphony integration program', url: 'https://www.oracle.com/europe/food-beverage/restaurant-pos-systems/pos-integrations/partners/' },
      { title: 'Transaction Services', url: 'https://docs.oracle.com/cd/F32325_01/doc.192/f32328/c_web_service.htm' },
      { title: 'Current STS Gen 2 API guide', url: 'https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/introduction.html' },
    ],
    steps: ['Confirm the Simphony version and whether STS Gen 2 cloud or location-level access is required.', 'Complete Oracle integration onboarding and request a test environment.', 'Configure the organization, property, revenue center, menu levels, tender and workstation permissions with an authorized administrator.', 'Implement the approved authentication method and verify checks, payments, modifiers, routing and status before restaurant activation.'],
    limitations: ['Connector not implemented; environment and configuration access are pending.', 'Cloud and location-level authentication differ; no arbitrary merchant URL is accepted.'],
  },
  { id: 'par', name: 'PAR', product: 'PAR POS / Ordering (product and API version must be confirmed)', implementation: 'access_required',
    requirement: 'PAR integration agreements, discovery and access to the exact POS/Ordering environment.',
    documents: [
      { title: 'Integration onboarding', url: 'https://developers.partech.com/docs/dev-portal-developer-resources/welcome' },
      { title: 'POS Cloud APIs', url: 'https://developers.partech.com/docs/parpos-cloud-apis/' },
      { title: 'Ordering API changes', url: 'https://developers.partech.com/docs/ordering-api/api-changelog' },
    ],
    steps: ['Identify the PAR POS product and whether direct POS or PAR Ordering access is needed.', 'Complete the integration agreements, registration and technical discovery.', 'Obtain the current sandbox contract and supported payment processors; confirm the cart-to-order flow for the assigned version.', 'Implement, self-certify and verify the restaurant configuration before enabling customer authorization.'],
    limitations: ['Connector not implemented; agreements, product scope and sandbox access are pending.', 'PAR Ordering and PAR POS APIs are different products; endpoints and payment support must not be guessed.'],
  },
  { id: 'saipos', name: 'Saipos', product: 'Saipos ordering integration (not merely Data API)', implementation: 'access_required',
    requirement: 'Saipos partner access for incoming orders and a test store. Data API access alone is insufficient.',
    documents: [
      { title: 'Saipos platform and integrations', url: 'https://saipos.com/' },
      { title: 'Data API scope and access', url: 'https://saipos-data-api.readme.io/reference/introducao' },
    ],
    steps: ['Contact Saipos for the incoming-order integration contract and a test store.', 'Distinguish the read-oriented Data API from the integration that accepts orders.', 'Confirm store authorization, item/modifier identifiers, payment methods and fiscal/kitchen responsibilities.', 'Implement the approved order and status APIs, complete validation, then let the restaurant authorize the connection through the guided setup.'],
    limitations: ['Connector not implemented; incoming-order API documentation and test store are pending.', 'A Data API token is not proof that the account can accept orders.'],
  },
]
export function guideFor(provider: PosProvider): PosGuide { return POS_GUIDES.find(guide => guide.id === provider)! }
