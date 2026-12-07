import 'server-only';
import type { HttpMethod } from '../core';
import * as appMessages from '@/app/api/v1/chat/app/messages/route';
import * as appConversations from '@/app/api/v1/chat/app/conversations/route';
import * as appConversation from '@/app/api/v1/chat/app/conversations/[id]/route';
import * as appConversationRead from '@/app/api/v1/chat/app/conversations/[id]/read/route';
import * as appConversationTopics from '@/app/api/v1/chat/app/conversations/[id]/topics/route';
import * as appUnread from '@/app/api/v1/chat/app/unread/route';
import * as appSearch from '@/app/api/v1/chat/app/search/route';
import * as appSettings from '@/app/api/v1/chat/app/settings/route';
import * as appRefs from '@/app/api/v1/chat/app/refs/route';
import * as messageStop from '@/app/api/v1/chat/messages/[id]/stop/route';

/** In-app chat: the v1 route module behind each tool path (routes.ts merges these). */
export const APP_CHAT_ROUTE_MODULES: Record<string, Partial<Record<HttpMethod, unknown>>> = {
  '/api/v1/chat/app/messages': appMessages,
  '/api/v1/chat/app/conversations': appConversations,
  '/api/v1/chat/app/conversations/{id}': appConversation,
  '/api/v1/chat/app/conversations/{id}/read': appConversationRead,
  '/api/v1/chat/app/conversations/{id}/topics': appConversationTopics,
  '/api/v1/chat/app/unread': appUnread,
  '/api/v1/chat/app/search': appSearch,
  '/api/v1/chat/app/settings': appSettings,
  '/api/v1/chat/app/refs': appRefs,
  '/api/v1/chat/messages/{id}/stop': messageStop,
};
