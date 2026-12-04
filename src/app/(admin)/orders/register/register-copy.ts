import { cashCurrencyDigits } from '@/lib/orders/cash-money'
import { restaurantPosLocale, type PosLocale } from '@/lib/orders/pos-locale'

export type RegisterLocale = PosLocale

export function selectRegisterLocale(currency: string, locale?: RegisterLocale): RegisterLocale {
  return locale ?? restaurantPosLocale(null, currency)
}

export function formatRegisterAmount(minor: number, currency: string, locale: RegisterLocale) {
  const digits = cashCurrencyDigits(currency)
  return new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(minor / 10 ** digits)
}

const en = {
  title: 'Cash register', location: 'Location', noLocation: 'Add an active location to use the cash register.',
  drawer: 'Drawer status', shiftOpen: 'Shift open', drawerClosed: 'Drawer closed', openingCash: 'Opening cash', expectedCash: 'Expected cash',
  refreshing: 'Refreshing register…', refresh: 'Refresh register', stale: ' Showing the last confirmed register data.',
  receipt: 'Cash payment receipt', nonFiscal: 'Non-fiscal receipt', order: 'Order', receiptNumber: 'Receipt', paid: 'Amount paid',
  received: 'Cash received', change: 'Change', print: 'Print receipt', printHint: 'Select 80 mm roll paper in the print dialog.',
  savedAction: 'Saved register action', recording: 'Recording action…', awaiting: 'A register action is awaiting confirmation.', retry: 'Retry saved action',
  openShift: 'Open shift', collect: 'Collect cash', chooseOrder: 'Choose an order', noUnpaid: 'No orders are awaiting cash at this location.',
  receivedTooLow: 'Cash received must cover the order total.', recordPayment: 'Record cash payment', paymentRecorded: 'Payment recorded.',
  movement: 'Cash movement', movementDirection: 'Movement', cashIn: 'Add cash', cashOut: 'Remove cash', amount: 'Amount', reason: 'Reason', recordMovement: 'Record movement',
  refund: 'Refund cash payment', noRefundable: 'No recent cash payments have a refundable balance.', orderToRefund: 'Order to refund',
  selectOrder: 'Select an order', refundable: 'refundable', refundAmount: 'Refund amount', refundReason: 'Refund reason', recordRefund: 'Record cash refund',
  closeShift: 'Close shift', countedCash: 'Counted cash', closeNote: 'Close note', noteRequired: '(required for a difference)',
  lastClose: 'Last close', difference: 'Difference', downloadCloseCsv: 'Download shift CSV', recent: 'Recent register activity', shiftBalanced: 'Shift closed. Cash count matches.',
  entry: { open: 'Shift opened', cash_in: 'Cash added', cash_out: 'Cash removed', collect: 'Payment collected', refund: 'Cash refunded', close: 'Shift closed' },
  refundRecorded: (amount: string, order: string) => `Cash refund recorded. ${amount} for order #${order}.`,
  closeDifference: (amount: string, short: boolean) => `Shift closed. ${amount} ${short ? 'short' : 'over'}.`,
  error: {
    refundOrder: 'Choose a refundable cash order.', refundZero: 'Enter a refund amount greater than zero.',
    refundLimit: 'The refund exceeds the remaining refundable amount.', refundReason: 'Enter a reason for the cash refund.',
    restore: 'Could not restore register actions in this tab. Check this device before recording cash.',
    load: 'Could not refresh the cash register.', rejected: 'The register action was declined. Check the latest drawer before trying again.',
    uncertain: 'The result could not be confirmed. Retry the saved action before recording any more cash here.',
    save: 'Could not save this action for retry. No request was sent.', whole: 'Enter an amount in whole currency units.',
    decimals: (digits: number) => `Enter an amount with up to ${digits} decimal places.`,
    movement: 'Enter a positive amount and a reason for the cash movement.',
    closeReason: 'Enter a reason when the cash count differs from the expected amount.',
    print: 'Could not open the print dialog. Try again.',
  },
}

const pt: typeof en = {
  title: 'Caixa', location: 'Unidade', noLocation: 'Adicione uma unidade ativa para usar o caixa.',
  drawer: 'Situação do caixa', shiftOpen: 'Turno aberto', drawerClosed: 'Caixa fechado', openingCash: 'Fundo de caixa', expectedCash: 'Saldo esperado',
  refreshing: 'Atualizando o caixa…', refresh: 'Atualizar caixa', stale: ' Exibindo os últimos dados confirmados do caixa.',
  receipt: 'Comprovante de pagamento', nonFiscal: 'Sem valor fiscal', order: 'Pedido', receiptNumber: 'Comprovante', paid: 'Valor pago',
  received: 'Dinheiro recebido', change: 'Troco', print: 'Imprimir comprovante', printHint: 'Selecione papel em bobina de 80 mm na janela de impressão.',
  savedAction: 'Operação salva do caixa', recording: 'Registrando operação…', awaiting: 'Uma operação do caixa aguarda confirmação.', retry: 'Tentar novamente a operação salva',
  openShift: 'Abrir turno', collect: 'Receber em dinheiro', chooseOrder: 'Escolha um pedido', noUnpaid: 'Nenhum pedido aguarda pagamento em dinheiro nesta unidade.',
  receivedTooLow: 'O valor recebido deve cobrir o total do pedido.', recordPayment: 'Registrar pagamento em dinheiro', paymentRecorded: 'Pagamento registrado.',
  movement: 'Movimentação de caixa', movementDirection: 'Movimentação', cashIn: 'Adicionar dinheiro', cashOut: 'Retirar dinheiro', amount: 'Valor', reason: 'Motivo', recordMovement: 'Registrar movimentação',
  refund: 'Estornar pagamento em dinheiro', noRefundable: 'Nenhum pagamento recente em dinheiro tem saldo para estorno.', orderToRefund: 'Pedido para estornar',
  selectOrder: 'Selecione um pedido', refundable: 'disponível para estorno', refundAmount: 'Valor do estorno', refundReason: 'Motivo do estorno', recordRefund: 'Registrar estorno em dinheiro',
  closeShift: 'Fechar turno', countedCash: 'Valor contado', closeNote: 'Observação de fechamento', noteRequired: '(obrigatória em caso de diferença)',
  lastClose: 'Último fechamento', difference: 'Diferença', downloadCloseCsv: 'Baixar CSV do fechamento', recent: 'Movimentações recentes do caixa', shiftBalanced: 'Turno fechado. O valor contado confere.',
  entry: { open: 'Turno aberto', cash_in: 'Dinheiro adicionado', cash_out: 'Dinheiro retirado', collect: 'Pagamento recebido', refund: 'Estorno em dinheiro', close: 'Turno fechado' },
  refundRecorded: (amount, order) => `Estorno de ${amount} em dinheiro registrado para o pedido #${order}.`,
  closeDifference: (amount, short) => `Turno fechado. ${short ? 'Faltaram' : 'Sobraram'} ${amount}.`,
  error: {
    refundOrder: 'Escolha um pedido pago em dinheiro com saldo para estorno.', refundZero: 'Informe um valor de estorno maior que zero.',
    refundLimit: 'O valor excede o saldo disponível para estorno.', refundReason: 'Informe o motivo do estorno em dinheiro.',
    restore: 'Não foi possível recuperar as operações do caixa nesta aba. Verifique o dispositivo antes de registrar dinheiro.',
    load: 'Não foi possível atualizar o caixa.', rejected: 'A operação foi recusada. Atualize o caixa antes de tentar novamente.',
    uncertain: 'Não foi possível confirmar o resultado. Tente novamente a operação salva antes de registrar outra movimentação.',
    save: 'Não foi possível salvar a operação para nova tentativa. Nenhum pedido foi enviado ao servidor.', whole: 'Informe um valor inteiro, sem casas decimais.',
    decimals: digits => `Informe um valor com até ${digits} casas decimais.`,
    movement: 'Informe um valor positivo e um motivo para a movimentação.',
    closeReason: 'Informe um motivo quando o valor contado for diferente do saldo esperado.',
    print: 'Não foi possível abrir a janela de impressão. Tente novamente.',
  },
}

export const REGISTER_COPY = { 'en-US': en, 'pt-BR': pt }

const SERVER_ERROR_PT: Record<string, string> = {
  'Cash register is unavailable': 'O caixa está indisponível.',
  'Sign in to open the cash register': 'Entre na sua conta para abrir o caixa.',
  'Cash register requires staff ordering to be enabled': 'Ative os pedidos da equipe para usar o caixa.',
  'Restaurant currency must be verified': 'Confira a moeda configurada para o restaurante.',
  'Register location is unavailable': 'A unidade selecionada está indisponível para o caixa.',
  'Select a register location': 'Selecione a unidade do caixa.',
  'Expected a JSON request': 'Não foi possível ler os dados da operação.',
  'Invalid register operation': 'Operação de caixa inválida.',
  'Forbidden': 'Você não tem permissão para esta operação.',
  'Invalid cash register context': 'Não foi possível verificar os dados do caixa.',
  'Invalid cash amount': 'Valor em dinheiro inválido.',
  'Enter a cash movement reason': 'Informe o motivo da movimentação.',
  'Invalid cash register operation key': 'A chave da operação do caixa é inválida.',
  'Invalid cash drawer': 'Caixa inválido.',
  'Invalid order': 'Pedido inválido.',
  'Invalid cash register operation': 'Operação de caixa inválida.',
  'Order total cannot be verified': 'Não foi possível verificar o total do pedido.',
  'Order total cannot be represented in cash minor units': 'O total do pedido não pode ser convertido nas unidades da moeda do caixa.',
  'Order total cannot be collected in cash': 'O total do pedido não pode ser recebido em dinheiro.',
  'Active location not found': 'Não foi possível encontrar uma unidade ativa.',
  'Order not found at this location': 'Pedido não encontrado nesta unidade.',
  'Order is already collected or unavailable for cash collection': 'O pedido já foi pago ou não está disponível para pagamento em dinheiro.',
  'Order currency does not match the cash drawer': 'A moeda do pedido é diferente da moeda do caixa.',
  'Cash received is below the order total': 'O dinheiro recebido é menor que o total do pedido.',
  'Verified cash collection not found for this order': 'Não foi encontrado um pagamento em dinheiro confirmado para este pedido.',
  'Original cash collection currency does not match the cash drawer': 'A moeda do pagamento original é diferente da moeda do caixa.',
  'Refund amount exceeds the remaining cash collected': 'O valor excede o saldo disponível para estorno.',
  'A manager must approve this cash register operation': 'Um gerente precisa aprovar esta operação.',
  'Cash register operation key was already used': 'A chave da operação do caixa já foi usada.',
  'A cash drawer is already open at this location': 'Já existe um caixa aberto nesta unidade.',
  'Set a restaurant currency before opening the cash drawer': 'Configure a moeda do restaurante antes de abrir o caixa.',
  'This cash drawer is no longer open': 'Este caixa não está mais aberto.',
  'Cash movement would exceed the drawer balance limits': 'A movimentação excederia os limites do saldo do caixa.',
  'Cash drawer changed during the operation': 'O caixa mudou durante a operação. Atualize os dados.',
  'Cash register timestamp is unavailable': 'Não foi possível confirmar o horário da operação.',
  'Order changed during cash collection': 'O pedido mudou durante o recebimento em dinheiro.',
}

export function registerErrorMessage(body: { error?: unknown } | null, fallback: string, locale: RegisterLocale) {
  if (typeof body?.error !== 'string' || !body.error.trim()) return fallback
  if (locale === 'en-US') return body.error
  return Object.hasOwn(SERVER_ERROR_PT, body.error) ? SERVER_ERROR_PT[body.error] : fallback
}
