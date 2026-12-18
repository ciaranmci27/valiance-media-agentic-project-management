/** Browser-only substitutes for the surrounding shell. Never imported by the app. */
import type { ComponentProps } from 'react';
import { DEFAULT_BRAND } from '@/lib/brand';
import { MODULE_IDS } from '@/lib/modules/registry';
const url = new URL(location.href);
const member = url.searchParams.get('tab') === 'assistant';
const modules = MODULE_IDS.filter(id => id !== 'inbox' || url.searchParams.has('mail'));
const teamMemberId = member ? 'member' : 'owner';
const rights = member ? ['projects.read', 'inbound_email.personal'] : ['*'];
const access = { member_id: teamMemberId, role: teamMemberId, status: 'active', modules, app_permissions: rights, api_permissions: rights };
export const useAuth = () => ({ teamMemberId, access, refreshAccess: async () => {} });
export const useDemo = () => ({ isDemoMode: false });
export const useApp = () => ({ team: [], apiKeys: [], projects: [], businessSettings: {} });
export const useBrand = () => DEFAULT_BRAND;
export const useAppTimeZone = () => 'America/Phoenix';
export const useRouter = () => ({ replace: (s: string) => location.replace(s), push: (s: string) => location.assign(s) });
export const useSearchParams = () => new URLSearchParams(location.search);
export const usePathname = () => location.pathname;
export default function Link({ href, children, className }: ComponentProps<'a'>) {
  return <a href={href} className={className}>{children}</a>;
}
