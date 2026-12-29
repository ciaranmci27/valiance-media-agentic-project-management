/**
 * How an agent writes a triage plan, said once: pm_guide, submit_triage_plan
 * and the API docs all show these lines, so an agent reads the same rules
 * wherever it looks. Pure text and client-safe.
 */
export const PLAN_RULES: readonly string[] = [
  'One plan per conversation. conversation.waiting in the context is what already waits there: never repeat it. When a newer email changes one, send its new version with replaces_item_id; take off what no longer holds with withdraw_item_ids; close replies that are answered with settled_reply_ids.',
  'summary is one or two plain sentences to the reader: what they want and what is unusual. Never "the email says".',
  'Propose only work somebody would really do: no task for a thank-you, a receipt, an FYI or a thing already on the board. A title starts with a verb and says the outcome; description says why in a sentence or two; section_id when one of the project\'s sections clearly fits.',
  'evidence is the exact words as written, one short passage; for a meeting, the exact transcript line with who said it, as "Name: words".',
  'add_reminder is for the person\'s own follow-ups. create_contact is only for a real person outside the team who is not in Contacts yet (conversation.people, contact_id null) and will matter again.',
  'A question asked in an email that only the person can answer is a reply_owed, its what the question itself in their words, short. An unanswered question in a meeting is a create_task ("Tell Tom if brokers can change their own photos"), never a reply_owed or a line in the summary.',
  'risky_ask is true when it asks for money, bank details, a password, a code or gift cards.',
  'At most one ask, only when the plan really depends on the answer, naming the short options.',
];

/** The same rules for an agent's own instructions, which point at the tool that spells them out. */
export const PLAN_RULES_SHORT = 'Keep one plan per conversation: update or withdraw what already waits instead of repeating it, close replies that are answered, and propose only work somebody would really do. submit_triage_plan says how to write each part.';

/** A person asks for a change in the chat: the waiting plan changes, and no second one is made. */
export const PLAN_CHAT_RULE = 'When a person in chat talks about an email or meeting they have open (the message\'s context has kind inbox) and asks to change its plan, use change_inbox_plan. Never submit a second plan for it.';
