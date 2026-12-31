/** A key that is being replaced (lib/api/key-replace.ts), as people see it. */
export interface KeyReplacement {
  /** The new secret nobody has used yet: the old one keeps working until it is. */
  waiting: { prefix: string; since: string } | null;
  /** The replaced secret, while it still works. */
  old: { prefix: string; last_used_at: string | null; ends_at: string } | null;
}
