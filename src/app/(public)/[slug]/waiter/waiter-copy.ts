import { formatMoney } from '@/components/menu/menu-i18n'

export type WaiterLocale = 'en-US' | 'pt-BR'

const EN = {
  heading: 'Waiter Interface',
  free: 'Free', active: 'Active', ready: 'Ready',
  location: 'Location', selectLocation: 'Select a location',
  locationsUnavailable: 'Locations could not be loaded. Reload before starting an order.',
  tableUpdatesUnavailable: 'Table updates are unavailable. The latest status may have changed.',
  orderConfirmed: 'Order confirmed.',
  newCounterSale: 'New counter sale',
  openRegister: 'Open cash register',
  collectInRegister: (order: string) => `Collect #${order} in the cash register`,
  noTables: 'No tables configured',
  addTables: 'Go to Store Settings → Table Management to add tables.',
  backToTables: 'Back to tables',
  newOrderFor: 'New order for', counterSale: 'Counter sale',
  sent: 'Sent!', all: 'All', options: 'options', add: 'Add',
  chooseOptions: (name: string) => `Choose options for ${name}`,
  removeProduct: (name: string) => `Remove ${name}`,
  addProduct: (name: string) => `Add ${name}`,
  removeOne: (name: string) => `Remove one ${name}`,
  addOne: (name: string) => `Add one ${name}`,
  itemCount: (count: number) => `${count} ${count === 1 ? 'item' : 'items'}`,
  sending: 'Sending…', retry: 'Try again',
  sendToTable: (table: string) => `Send order — ${table}`,
  sendCounterOrder: 'Send counter order',
  awaitingConfirmation: 'A previous order is waiting for confirmation.',
  checking: 'Checking order…', recover: 'Recover order',
  cannotConfirm: 'The order could not be confirmed. Recover it before sending another round.',
  orderNotSent: (message: string, _status: number) => `Order not sent: ${message}`,
}

const PT: typeof EN = {
  heading: 'Pedidos do garçom',
  free: 'Livre', active: 'Em atendimento', ready: 'Pedido pronto',
  location: 'Unidade', selectLocation: 'Selecione uma unidade',
  locationsUnavailable: 'Não foi possível carregar as unidades. Recarregue a página antes de iniciar um pedido.',
  tableUpdatesUnavailable: 'As mesas não estão sendo atualizadas. A situação exibida pode ter mudado.',
  orderConfirmed: 'Pedido confirmado.',
  newCounterSale: 'Nova venda no balcão',
  openRegister: 'Abrir caixa',
  collectInRegister: order => `Receber pedido #${order} no caixa`,
  noTables: 'Nenhuma mesa cadastrada',
  addTables: 'Para cadastrar mesas, abra o gerenciamento de mesas nas configurações da loja.',
  backToTables: 'Voltar para as mesas',
  newOrderFor: 'Novo pedido para', counterSale: 'Venda no balcão',
  sent: 'Enviado!', all: 'Todos', options: 'opções', add: 'Adicionar',
  chooseOptions: name => `Escolher opções de ${name}`,
  removeProduct: name => `Remover ${name}`,
  addProduct: name => `Adicionar ${name}`,
  removeOne: name => `Remover uma unidade de ${name}`,
  addOne: name => `Adicionar uma unidade de ${name}`,
  itemCount: count => `${count} ${count === 1 ? 'item' : 'itens'}`,
  sending: 'Enviando…', retry: 'Tentar novamente',
  sendToTable: table => `Enviar pedido — ${table}`,
  sendCounterOrder: 'Enviar pedido do balcão',
  awaitingConfirmation: 'Um pedido anterior está aguardando confirmação.',
  checking: 'Verificando pedido…', recover: 'Recuperar pedido',
  cannotConfirm: 'Não foi possível confirmar o pedido. Recupere esse pedido antes de enviar outro.',
  orderNotSent: (message, status) => {
    if (message === 'This table belongs to another location') return 'Pedido não enviado. A mesa pertence a outra unidade.'
    if (message === 'Unknown location for this restaurant' || message === 'This table location is unavailable') return 'Pedido não enviado. Recarregue a página e selecione uma unidade disponível.'
    if (message === 'This table is unavailable. Reload the table list.') return 'Pedido não enviado. A mesa está indisponível. Recarregue a lista de mesas.'
    if (status === 401) return 'Pedido não enviado. Entre novamente na sua conta.'
    if (status === 403) return 'Pedido não enviado. Verifique se sua conta tem acesso para registrar pedidos.'
    if (status === 429) return 'Pedido não enviado. Aguarde um momento e tente novamente.'
    return 'Pedido não enviado. Confira os itens e as opções antes de tentar novamente.'
  },
}

export function waiterPresentation(locale: WaiterLocale, currency: string) {
  const lang = locale === 'pt-BR' ? 'pt' : 'en'
  const copy = lang === 'pt' ? PT : EN
  return { copy, lang, price: (amount: number) => formatMoney(amount, currency, lang) }
}
