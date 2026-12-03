-- Suggestions first.
--
-- Every agent plan item is a suggestion a person adds or skips, the same for
-- email and meetings. An inbox can switch on "Apply automatically, I can
-- undo": the items the triage policy allows are then applied, each with
-- Undo. Strangers and prospects, a suspicious message, a sender who is not
-- verified, and anything about money or the account always wait for a
-- person. Off for every inbox, existing ones included. On a personal inbox
-- only its owner changes it; on a shared inbox, whoever manages inboxes.
-- Agents never change it.
--
-- Additive and safe to run twice. The previous release's code never reads
-- the column, so it keeps working before or after this runs.

ALTER TABLE pm.inboxes
  ADD COLUMN IF NOT EXISTS auto_apply boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN pm.inboxes.auto_apply IS
  'Apply automatically, I can undo: the plan items the triage policy allows are applied (each with Undo) instead of waiting as suggestions. Money, account matters, strangers, prospects, unverified senders and suspicious mail always wait. Only plans triage reads it (and meetings, which are always planned). People only: a personal inbox''s owner, or whoever manages a shared inbox.';
