import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';
import { accessAllowsEntity, apiKeyAllows } from './access';
import { logAudit } from './audit';

const FIELDS = ['name', 'email', 'phone', 'company'] as const;
type Field = (typeof FIELDS)[number];
type Row = Record<string, unknown>;

/** Why a lead's new value did not reach its linked contact. */
type Kept = 'needs_contacts_manage' | 'contact_differs' | 'new_value_blank' | 'not_saved';
const KEPT_WORDS: Record<Kept, string> = {
  needs_contacts_manage: 'you may not edit contacts',
  contact_differs: 'the contact already had its own value',
  new_value_blank: 'a blank never replaces a contact value',
  not_saved: 'saving the contact failed',
};

export interface LinkedContactResult {
  contact_id: string;
  updated: Field[];
  not_changed: { field: Field; reason: Kept }[];
  message: string;
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const same = (field: Field, a: unknown, b: unknown) =>
  (field === 'email' ? text(a).toLowerCase() === text(b).toLowerCase() : text(a) === text(b));

/**
 * A lead's name, email, phone and company also live on its linked contact,
 * and the lead form changes both. Over the API the contact follows only while
 * it still held the lead's old value, never to a blank, and only for a caller
 * who may edit that contact. Whatever stayed is named, so nobody believes the
 * contact changed. Null when there was nothing to carry over.
 */
export async function syncLeadContact(
  db: SupabaseClient,
  caller: { access: AccessContext; scopes: string[]; teamMemberId: string; apiKeyId: string; assistantActions?: string[] },
  before: Row,
  after: Row,
  sent: Row,
): Promise<LinkedContactResult | null> {
  const contactId = after.contact_id;
  const changed = FIELDS.filter((field) => sent[field] !== undefined && text(before[field]) !== text(after[field]));
  if (typeof contactId !== 'string' || !changed.length) return null;
  const { data: contact, error } = await db.from('contacts').select('*').eq('id', contactId).is('deleted_at', null).maybeSingle();
  if (error) throw error;
  if (!contact) return null;
  const { access, scopes, teamMemberId, apiKeyId, assistantActions } = caller;
  const mayEdit = apiKeyAllows(access, scopes, 'contacts.manage')
    && (!assistantActions || assistantActions.includes('contacts.edit'))
    && await accessAllowsEntity(db, access, teamMemberId, 'contact', contactId, 'api');

  const patch: Row = {};
  const kept: LinkedContactResult['not_changed'] = [];
  for (const field of changed) {
    if (!mayEdit) kept.push({ field, reason: 'needs_contacts_manage' });
    else if (same(field, contact[field], after[field])) continue;
    else if (!same(field, contact[field], before[field])) kept.push({ field, reason: 'contact_differs' });
    else if (!text(after[field])) kept.push({ field, reason: 'new_value_blank' });
    else patch[field] = after[field];
  }
  let updated = Object.keys(patch) as Field[];
  if (updated.length) {
    // Only while the contact still reads as it did a moment ago.
    let query = db.from('contacts').update(patch).eq('id', contactId).is('deleted_at', null);
    for (const field of updated) query = query.eq(field, contact[field]);
    const { data: saved, error: saveError } = await query.select().maybeSingle();
    if (saveError || !saved) {
      if (saveError) console.error('[leads] the linked contact was not updated:', saveError);
      kept.push(...updated.map((field) => ({ field, reason: saveError ? 'not_saved' as const : 'contact_differs' as const })));
      updated = [];
    } else {
      logAudit(db, {
        method: 'PATCH', endpoint: `/api/v1/contacts/${contactId}`, entityType: 'contact', entityId: contactId,
        apiKeyId, teamMemberId, requestBody: patch, beforeSnapshot: contact, afterSnapshot: saved, statusCode: 200,
      });
    }
  }
  if (!updated.length && !kept.length) return null;
  return {
    contact_id: contactId, updated, not_changed: kept,
    message: [
      ...(updated.length ? [`The linked contact's ${updated.join(', ')} changed too.`] : []),
      ...kept.map(({ field, reason }) => `The linked contact's ${field} was not changed: ${KEPT_WORDS[reason]}.`),
    ].join(' '),
  };
}
