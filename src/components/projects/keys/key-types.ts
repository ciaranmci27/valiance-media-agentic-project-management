import { Code, CreditCard, Database, Hash, KeyRound, Landmark, Terminal, type LucideIcon } from 'lucide-react';
import { CREDENTIAL_FIELDS, type CredentialFieldDef } from '@/lib/credential-fields';
import { CREDENTIAL_CATEGORIES, type CredentialCategory } from '@/lib/types';

/** What each kind of key is called, its icon, and an example of a name for one. */
const KEY_TYPES: Record<CredentialCategory, { label: string; icon: LucideIcon; example: string }> = {
  login: { label: 'Login', icon: KeyRound, example: 'Website admin' },
  api_key: { label: 'API key', icon: Code, example: 'Stripe live key' },
  ssh_key: { label: 'SSH key', icon: Terminal, example: 'Web server' },
  database: { label: 'Database', icon: Database, example: 'Production database' },
  credit_card: { label: 'Credit card', icon: CreditCard, example: 'Company card' },
  ach: { label: 'Bank account', icon: Landmark, example: 'Operating account' },
};

const isCurrent = (category: string): category is CredentialCategory => (CREDENTIAL_CATEGORIES as readonly string[]).includes(category);

/** A key's type. Rows from before the types were consolidated may still say hosting, cms, ftp, dns, email or other. */
export function keyType(category: string): { label: string; icon: LucideIcon; example: string; current: boolean } {
  return isCurrent(category)
    ? { ...KEY_TYPES[category], current: true }
    : { label: category.charAt(0).toUpperCase() + category.slice(1), icon: Hash, example: 'Website admin', current: false };
}

/** The fields a key of this type holds; the old types were all a username, a password and an address. */
export const keyFields = (category: string): CredentialFieldDef[] => (isCurrent(category) ? CREDENTIAL_FIELDS[category] : CREDENTIAL_FIELDS.login);

export const KEY_TYPE_KEYS = CREDENTIAL_CATEGORIES;
