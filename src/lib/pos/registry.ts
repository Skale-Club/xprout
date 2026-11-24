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
  { id: 'clover', name: 'Clover', product: 'Clover Platform Orders API', implementation: 'access_required',
    requirement: 'Clover developer application, test merchant and confirmed payment/program eligibility.',
    documents: [
      { title: 'Orders integration', url: 'https://docs.clover.com/dev/docs/create-an-atomic-order' },
      { title: 'Payment program requirements', url: 'https://docs.clover.com/dev/docs/application' },
    ],
    steps: ['Create a developer application and Sandbox merchant in the supported region.', 'Confirm the application program and payment processing rules with Clover before choosing the checkout flow.', 'Request merchant authorization for inventory, orders and the approved payment functions.', 'After implementation, verify atomic-order creation, payment, printer/KDS routing and retry behavior in the merchant environment.'],
    limitations: ['Connector not implemented; safe atomic-create recovery and commercial payment eligibility must be confirmed.', 'The semi-integration program requires Clover processing; the Platform API separately documents external-tender bookkeeping. Confirm which program applies.', 'An order record alone does not prove printer or KDS delivery.'],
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
    requirement: 'PAR POS API access and an assigned integration location. Confirm direct POS versus PAR Ordering with the POS API team.',
    documents: [
      { title: 'PAR POS API access and support', url: 'https://developers.partech.com/docs/parpos-cloud-apis/soap/contactus' },
      { title: 'POS Cloud APIs', url: 'https://developers.partech.com/docs/parpos-cloud-apis/' },
      { title: 'POS REST Order Service', url: 'https://developers.partech.com/docs/parpos-cloud-apis/rest/orderservice' },
      { title: 'Ordering API changes', url: 'https://developers.partech.com/docs/ordering-api/api-changelog' },
    ],
    steps: ['Identify the PAR POS product and whether direct POS or PAR Ordering access is needed. Punchh loyalty registration does not provide POS API access.', 'Contact the PAR POS API team for the exact access requirements, integration credentials and test location.', 'Confirm REST Order/Settings services versus legacy SOAP, payment/tender configuration and the explicit send-to-kitchen flow. PAR Ordering uses a different cart-to-order API.', 'Implement and verify the approved contract and restaurant configuration before enabling customer authorization.'],
    limitations: ['Connector not implemented; agreements, product scope and sandbox access are pending.', 'PAR Ordering and PAR POS APIs are different products; endpoints and payment support must not be guessed.'],
  },
  { id: 'saipos', name: 'Saipos', product: 'Saipos ordering integration (not merely Data API)', implementation: 'access_required',
    requirement: 'Saipos Developer Orders API accreditation, issued Sandbox test store and per-store idPartner. Data API access alone is insufficient.',
    documents: [
      { title: 'Saipos platform and integrations', url: 'https://saipos.com/' },
      { title: 'Orders API and accreditation', url: 'https://saipos-docs-order-api.readme.io/reference/introducao' },
      { title: 'Orders setup guide', url: 'https://saipos-docs-order-api.readme.io/reference/guia-pratico-de-integra%C3%A7%C3%A3o' },
      { title: 'Data API scope and access', url: 'https://saipos-data-api.readme.io/reference/introducao' },
    ],
    steps: ['Register the integration company in Saipos Developer for the Orders API. Saipos documents automatic credential issuance and a supplied test store after registration.', 'Use the separate Orders API documentation; the paid Data API and Logistics API are different products.', 'Implement the requested order modules against the supplied test store and complete Saipos homologation with its required evidence.', 'After official approval, the restaurant opens Menu > Canais de Vendas e Integrações, configures the Xprout channel, adds its Xprout store code and payment mappings, enables the integration and saves to obtain idPartner.', 'Use the assigned idPartner to authorize the correct store. Complete Xprout superadmin approval and the guided order/status/kitchen acceptance before live activation.'],
    limitations: ['Connector not implemented; public Orders API documentation is available, but developer credentials/test-store acceptance and homologation are pending.', 'A Data API token is not proof that the account can accept orders.'],
  },
]
export function guideFor(provider: PosProvider): PosGuide { return POS_GUIDES.find(guide => guide.id === provider)! }
