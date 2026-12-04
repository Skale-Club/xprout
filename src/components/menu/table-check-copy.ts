export function guestTableCheckCopy(language: string) {
  switch (language.toLowerCase().split('-')[0]) {
    case 'pt':
      return {
        joined: 'Seu pedido entra na conta da mesa.',
        added: 'Pedido incluído na conta da mesa.',
        due: 'Saldo da mesa',
        expired: 'Este convite encerrou. Peça o convite atual ao garçom.',
        recovery: 'Não foi possível verificar o pedido anterior. Tente novamente para consultar o envio.',
        recovered: 'Pedido anterior recuperado. O carrinho atual foi mantido.',
        leave: 'Fazer um pedido separado',
      }
    case 'es':
      return {
        joined: 'Tu pedido se agrega a la cuenta de la mesa.',
        added: 'Pedido agregado a la cuenta de la mesa.',
        due: 'Saldo de la mesa',
        expired: 'Esta invitación ya terminó. Pídele al mesero la invitación actual.',
        recovery: 'No pudimos verificar el pedido anterior. Vuelve a intentarlo para consultar el envío.',
        recovered: 'Se recuperó el pedido anterior. Conservamos el carrito actual.',
        leave: 'Hacer un pedido separado',
      }
    default:
      return {
        joined: 'Your order will go on the table check.',
        added: 'Order added to the table check.',
        due: 'Table balance',
        expired: 'This invitation ended. Ask your server for the current one.',
        recovery: 'The previous order could not be verified. Retry to check its status.',
        recovered: 'The previous order was recovered. Your current cart was kept.',
        leave: 'Place a separate order',
      }
  }
}
