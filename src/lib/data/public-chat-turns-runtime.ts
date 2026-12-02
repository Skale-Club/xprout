import { ownedAdminTransaction } from './admin-menus-runtime'
import { readPublicChatAudio, readPublicChatHistory, readPublicChatTurn, savePublicChatTurn } from './public-chat-turns'

export const readOwnedPublicChatTurn = (slug: string, conversationId: string, guestPhone: string | null, menuId?: string | null, reviewTenantId?: string) =>
  ownedAdminTransaction(false, query => readPublicChatTurn(query, slug, conversationId, guestPhone, menuId, undefined, reviewTenantId))
export const readOwnedPublicChatAudio = (slug: string, conversationId: string, guestPhone: string | null, reviewTenantId?: string) =>
  ownedAdminTransaction(false, query => readPublicChatAudio(query, slug, conversationId, guestPhone, reviewTenantId))
export const saveOwnedPublicChatTurn = (input: Parameters<typeof savePublicChatTurn>[1]) =>
  ownedAdminTransaction(true, query => savePublicChatTurn(query, input))
export const readOwnedPublicChatHistory = (slug: string, conversationId: string, guestPhone: string | null, reviewTenantId?: string) =>
  ownedAdminTransaction(false, query => readPublicChatHistory(query, slug, conversationId, guestPhone, reviewTenantId))
