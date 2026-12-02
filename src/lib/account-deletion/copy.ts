import type { PublicLocale } from '@/lib/marketing/public-locale'

export const DELETION_PATH = '/delete-account'
export const DELETION_SUPPORT_EMAIL = 'support@xprout.app'

type DeletionCopy = {
  title: string
  intro: string
  requestTitle: string
  instructions: string
  emailAction: string
  emailSubject: string
  accountAction: string
  accountHelp: string
  sent: string
  unavailable: string
  scopeTitle: string
  scope: string
  retentionTitle: string
  retention: string
  owner: string
  privacy: string
}

export const deletionCopy: Record<PublicLocale, DeletionCopy> = {
  en: {
    title: 'Delete your Xprout account',
    intro: 'You can request deletion of your Xprout account and its associated data, even if you no longer have the app.',
    requestTitle: 'Request account deletion',
    instructions: 'If you cannot sign in, email support with the email address or phone number you use for Xprout. We will verify that the account belongs to you before processing the request. Keep your passwords and verification codes private.',
    emailAction: 'Email Xprout support',
    emailSubject: 'Xprout account deletion request',
    accountAction: 'Send a deletion request',
    accountHelp: 'You are signed in. Submit the request for this account and keep the reference number for support.',
    sent: 'Deletion request received. Your reference is',
    unavailable: 'The online request service is unavailable. You can still email Xprout support.',
    scopeTitle: 'What we delete',
    scope: 'We remove your Xprout profile, sign-in connections and sessions, stored account contact details, and the personal data we can identify as belonging to your account. Your Google account is separate.',
    retentionTitle: 'What we retain',
    retention: 'Restaurants may need to retain records of completed purchases for accounting, disputes or legal obligations. We remove account links and unnecessary contact information from Xprout records. Records already held by restaurants or other providers and copies in backups are handled under their applicable retention policies.',
    owner: 'If you are the only administrator of a restaurant, support will help verify a handoff or closure before removing your access. We will explain the steps for any active orders or subscription.',
    privacy: 'Privacy policy',
  },
  pt: {
    title: 'Excluir sua conta Xprout',
    intro: 'Você pode solicitar a exclusão da sua conta Xprout e dos dados associados, mesmo sem o aplicativo.',
    requestTitle: 'Solicitar exclusão da conta',
    instructions: 'Se não conseguir entrar, envie um email ao suporte com o endereço de email ou telefone que usa no Xprout. Vamos confirmar que a conta é sua antes de atender ao pedido. Mantenha suas senhas e códigos de verificação em sigilo.',
    emailAction: 'Enviar email ao suporte Xprout',
    emailSubject: 'Solicitação de exclusão de conta Xprout',
    accountAction: 'Enviar solicitação de exclusão',
    accountHelp: 'Você está conectado. Envie o pedido para esta conta e guarde a referência para falar com o suporte.',
    sent: 'Recebemos a solicitação. Sua referência é',
    unavailable: 'A solicitação online está indisponível. Você ainda pode enviar um email ao suporte Xprout.',
    scopeTitle: 'O que excluímos',
    scope: 'Removemos seu perfil, vínculos de login e sessões do Xprout, os dados de contato da conta e os dados pessoais que conseguimos identificar como seus. Sua conta Google é separada.',
    retentionTitle: 'O que mantemos',
    retention: 'Restaurantes podem precisar guardar registros de compras concluídas para fins contábeis, disputas ou obrigações legais. Removemos dos registros do Xprout o vínculo com a conta e o contato desnecessário. Registros já mantidos por restaurantes ou outros fornecedores e cópias de segurança seguem as regras de retenção aplicáveis.',
    owner: 'Se você for o único administrador de um restaurante, o suporte vai ajudar a confirmar uma transferência ou o encerramento antes de remover seu acesso. Vamos orientar sobre pedidos ou assinaturas em andamento.',
    privacy: 'Política de privacidade',
  },
  es: {
    title: 'Eliminar tu cuenta de Xprout',
    intro: 'Puedes solicitar la eliminación de tu cuenta de Xprout y de sus datos asociados, aunque ya no tengas la aplicación.',
    requestTitle: 'Solicitar la eliminación de la cuenta',
    instructions: 'Si no puedes iniciar sesión, escribe al equipo de soporte con el correo o número que usas en Xprout. Verificaremos que la cuenta te pertenece antes de tramitar la solicitud. Mantén en privado tus contraseñas y códigos de verificación.',
    emailAction: 'Enviar un correo al soporte de Xprout',
    emailSubject: 'Solicitud de eliminación de cuenta de Xprout',
    accountAction: 'Enviar solicitud de eliminación',
    accountHelp: 'Has iniciado sesión. Envía la solicitud para esta cuenta y guarda la referencia para el equipo de soporte.',
    sent: 'Recibimos la solicitud. Tu referencia es',
    unavailable: 'El servicio de solicitud en línea no está disponible. Aún puedes contactar al soporte de Xprout por correo.',
    scopeTitle: 'Qué eliminamos',
    scope: 'Eliminamos tu perfil, las conexiones de inicio de sesión y las sesiones de Xprout, los datos de contacto de la cuenta y los datos personales que podemos identificar como tuyos. Tu cuenta de Google es independiente.',
    retentionTitle: 'Qué conservamos',
    retention: 'Los restaurantes pueden necesitar conservar registros de compras realizadas para la contabilidad, disputas u obligaciones legales. Quitamos de los registros de Xprout el vínculo con la cuenta y los datos de contacto innecesarios. Los registros que ya conservan los restaurantes u otros proveedores y las copias de seguridad se rigen por las normas de retención aplicables.',
    owner: 'Si eres el único administrador de un restaurante, el equipo de soporte te ayudará a verificar un traspaso o el cierre antes de retirar tu acceso. Te explicaremos los pasos para los pedidos o suscripciones en curso.',
    privacy: 'Política de privacidad',
  },
}
