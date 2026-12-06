import type { EndpointDoc } from '../docs-data';
import { TRASH_ENDPOINTS } from './trash';
import { PROJECTS_ENDPOINTS } from './projects';
import { WORKSPACE_ENDPOINTS } from './workspace';
import { ASSISTANTS_ENDPOINTS } from './assistants';
import { NOTIFICATIONS_ENDPOINTS } from './notifications';
import { INBOX_ENDPOINTS } from './inbox';
import { CRM_ENDPOINTS } from './crm';
import { MONEY_ENDPOINTS } from './money';
import { EMAIL_ENDPOINTS } from './email';
import { SETTINGS_ENDPOINTS } from './settings';
import { APP_CHAT_ENDPOINTS } from './app-chat';
import { IMPORT_ENDPOINTS } from './import';
import { APP_CHAT_FILES_ENDPOINTS } from './app-chat-files';
import { BUDGETS_ENDPOINTS } from './budgets';
import { AUTONOMY_ENDPOINTS } from './autonomy';

/** The API and MCP parity routes (2026-11-27), one file per area. Each names its own scopes. */
export const PARITY_ENDPOINTS: EndpointDoc[] = [
  ...TRASH_ENDPOINTS,
  ...PROJECTS_ENDPOINTS,
  ...WORKSPACE_ENDPOINTS,
  ...ASSISTANTS_ENDPOINTS,
  ...NOTIFICATIONS_ENDPOINTS,
  ...INBOX_ENDPOINTS,
  ...CRM_ENDPOINTS,
  ...MONEY_ENDPOINTS,
  ...EMAIL_ENDPOINTS,
  ...SETTINGS_ENDPOINTS,
  ...APP_CHAT_ENDPOINTS,
  ...IMPORT_ENDPOINTS,
  ...APP_CHAT_FILES_ENDPOINTS,
  ...BUDGETS_ENDPOINTS,
  ...AUTONOMY_ENDPOINTS,
];
