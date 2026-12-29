'use client';

/**
 * What each button of the assistant's card does. None of it hangs on a
 * component: an approval goes on when the peek that started it has closed.
 * It shows in the same frame, a failure puts it back and says why, and a
 * second press while one is on its way does nothing.
 */
import { toast } from '@/components/ui/Toast';
import { enqueue } from '@/lib/action-outbox';
import { changeThread, startThreadChange } from '@/lib/communications/inbox-actions';
import { actOnPlanItems, announceInboxChange, inboxClient, optimisticPlanItem } from '@/lib/communications/inbox-client';
import { composeAnswer, decisionsOf, type DecisionPick } from '@/lib/communications/inbox-decisions';
import { projectChangeUndo, type PlanItemPatch } from '@/lib/communications/inbox-optimistic';
import { INBOX_TABLES, type ApprovePlanRequest, type ApprovePlanResult, type InboxPlanItem, type InboxThreadDetail, type PlanLineEdits, type StartedWork } from '@/lib/communications/inbox-types';
import { livePlan, type LivePlan } from '@/lib/communications/live-plan';
import { peekRead } from '@/lib/query-cache';
import { inboxThreadRead } from '@/lib/reads';
import { changeDraft, planDraft } from './plan-store';
import { busyWords, doubtedMessage, readyReply, receiptShown, startedOn } from './status';

/** How long the ticks take to fill in before the plan folds into one line. */
const FILL_MS = 520;

export type Me = { id: string; name: string } | null;
/** What an action needs once it is on its way: the screen that started it may be gone by then (the peek closes on Approve). */
export interface Acting { isDemo: boolean; detail: InboxThreadDetail; me: Me; reload: () => void }

const reasonOf = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

/** The conversation as it shows now: what an Undo pressed later starts from. */
const shownNow = ({ detail, isDemo }: Acting): InboxThreadDetail => peekRead(inboxThreadRead(detail.id, isDemo)) ?? detail;

/** Reads the conversation again, here and in every list. */
function refresh({ detail, reload }: Acting) {
  announceInboxChange({ threadId: detail.id });
  reload();
}

/** A button that waits for the server: one at a time, and a failure says why. */
async function saving(on: Acting, failed: string, run: () => Promise<void>) {
  const id = on.detail.id;
  if (planDraft(id).saving) return;
  changeDraft(id, { saving: true });
  try {
    await run();
    refresh(on);
  } catch (error) {
    toast('error', reasonOf(error, failed));
  } finally {
    changeDraft(id, { saving: false });
  }
}

/** The line as it reads once approved, with what the person changed on it. */
function approved(item: InboxPlanItem, edits: PlanLineEdits | undefined): PlanItemPatch {
  const patch = optimisticPlanItem(item, 'accept');
  if (!edits) return patch;
  return { ...patch, due_date: item.due_date, remind_on: item.remind_on, remind_at: item.remind_at, changes: item.changes, suggested_assignee: item.suggested_assignee };
}

async function sendApproval({ isDemo, detail }: Acting, request: ApprovePlanRequest): Promise<ApprovePlanResult | null> {
  if (isDemo) return inboxClient(true).approvePlan(detail.id, request);
  // Saved first and sent once, so leaving the page mid-send loses nothing.
  const outcome = await enqueue({
    kind: 'inbox-approve', action: 'approve', targets: request.items.map((item) => item.id), scope: detail.id,
    url: `/api/workspace/inbox/threads/${detail.id}/approve`, body: request, tables: [...INBOX_TABLES], label: 'Approve', silent: true,
  }).result;
  if (outcome.status === 'done') return outcome.data as ApprovePlanResult;
  // Somebody else settled it first: what they did shows once it is read again.
  if (outcome.status === 'handled') { toast('info', outcome.message); return null; }
  throw new Error(outcome.status === 'failed' ? outcome.message : 'It was not approved');
}

export async function approve(on: Acting, plan: LivePlan, ticked: InboxPlanItem[], leftOut: string[], edits: Readonly<Record<string, PlanLineEdits>>) {
  const { detail, isDemo, me } = on;
  const id = detail.id;
  if (!ticked.length || planDraft(id).approving) return;
  // The rest of the app reads it as approved in this frame; the card holds the plan until its ticks have filled.
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  changeDraft(id, { approving: true, going: still ? null : plan, failed: {}, note: null, started: null });
  if (!still) setTimeout(() => changeDraft(id, { going: null }), FILL_MS);
  const at = new Date().toISOString();
  const settled = (patches: readonly PlanItemPatch[]) => startThreadChange(isDemo, shownNow(on), { kind: 'approve', patches, at, by: me });
  const handle = settled([...ticked.map((item) => approved(item, edits[item.id])), ...leftOut.map((line): PlanItemPatch => ({ id: line, state: 'dismissed' }))]);
  try {
    const result = await sendApproval(on, {
      items: ticked.map((item) => ({ id: item.id, ...(edits[item.id] ? { edits: edits[item.id] } : {}) })), left_out: leftOut,
    });
    handle.rollback();
    if (result) {
      // The server's own words in its place: links to what was made, and any line it could not do waiting again.
      settled(result.items).commit();
      changeDraft(id, { receipt: result.undo, failed: Object.fromEntries(result.failed.map((line) => [line.id, line.error])) });
      if (result.failed.length) {
        const [first] = result.failed;
        toast('error', result.failed.length === 1 ? `One did not go through: ${first.error}` : `${result.failed.length} did not go through. Each says why.`);
      }
    }
    refresh(on);
  } catch (error) {
    handle.rollback();
    changeDraft(id, { going: null });
    toast('error', `Could not approve it: ${reasonOf(error, 'try again')}`);
  } finally {
    changeDraft(id, { approving: false });
  }
}

/** Puts back what an approval did, or, for work the agent did on its own, that. */
export async function undoApprove(on: Acting, mode?: 'keep' | 'undo') {
  const { detail, isDemo } = on;
  const id = detail.id;
  const receipt = planDraft(id).receipt ?? receiptShown(detail);
  if (!receipt) return undoOwnWork(on);
  const known = startedOn(detail, receipt);
  if (!mode && known.length) return changeDraft(id, { started: known });
  await saving(on, 'Could not undo it', async () => {
    const kept = new Set(mode === 'keep' ? (planDraft(id).started ?? known).map((work: StartedWork) => work.item_id) : []);
    const back = [...receipt.approved.filter((line) => !kept.has(line)), ...receipt.left_out];
    const handles = [
      startThreadChange(isDemo, shownNow(on), { kind: 'plan_items', patches: back.map((line) => ({ id: line, state: 'pending' as const })) }),
      ...(receipt.handled ? [startThreadChange(isDemo, shownNow(on), { kind: 'handled_undo', ...receipt.handled })] : []),
    ];
    const takeBack = () => handles.forEach((handle) => handle.rollback());
    let answered: { undone: string[]; started: StartedWork[] };
    try {
      answered = await inboxClient(isDemo).undoApprove(id, receipt, mode);
    } catch (error) {
      takeBack();
      throw error;
    }
    // Somebody started since this was read: nothing was undone, and the card asks what to do.
    if (!mode && answered.started.length) {
      takeBack();
      changeDraft(id, { started: answered.started });
      return;
    }
    handles.forEach((handle) => handle.commit());
    changeDraft(id, { started: null, receipt: null, failed: {} });
  });
}

/** What the agent did before anybody approved anything (or before plans): taken back in one go, and put back the same way. */
async function undoOwnWork(on: Acting) {
  const client = inboxClient(on.isDemo);
  const id = on.detail.id;
  await saving(on, 'Could not undo it', async () => {
    const undo = await client.undoAgentWork(id, { message_ids: null });
    const [kept] = undo.kept;
    if (undo.plan_items.length + undo.tasks.length + undo.reminders.length + undo.links.length === 0) {
      toast('info', kept ? `${kept.label} was left: ${kept.reason}` : 'Nothing here could be undone');
      return;
    }
    toast(kept ? 'info' : 'success', kept ? `Undone. ${kept.label} was left: ${kept.reason}` : 'Undone', {
      action: { label: 'Put back', onClick: () => void saving(on, 'Could not put it back', async () => { await client.restoreAgentWork(id, undo); }) },
    });
  });
}

/** "I replied", from the person's own mail. */
export async function replied(on: Acting) {
  const { detail, isDemo, me } = on;
  const client = inboxClient(isDemo);
  await saving(on, 'Could not save it', async () => {
    const result = await changeThread(isDemo, detail, { kind: 'replied', at: new Date().toISOString(), by: me }, () => client.markReplied(detail.id));
    changeDraft(detail.id, { repliedTo: detail.messages[detail.messages.length - 1]?.id ?? null });
    toast('success', result.finished ? 'Done' : detail.channel === 'meeting' ? 'Marked as sent' : 'Marked as replied', {
      action: {
        label: 'Undo',
        onClick: () => void saving(on, 'Could not undo it', async () => {
          await changeThread(isDemo, shownNow(on), { kind: 'replied_undo', undo: result.undo }, () => client.undoReplied(detail.id, result.undo));
          changeDraft(detail.id, { repliedTo: null });
        }),
      },
    });
  });
}

/** Asks the agent for a plan or a reply. The card says it is at work until the conversation shows what came of it. */
export async function ask(on: Acting, what: 'plan' | 'draft') {
  const { detail, isDemo } = on;
  const client = inboxClient(isDemo);
  if (planDraft(detail.id).asked?.what === what && busyWords(detail, planDraft(detail.id).asked)) return;
  changeDraft(detail.id, { asked: { what, at: Date.now(), was: what === 'plan' ? livePlan(detail).at : detail.reply_draft?.id ?? null }, note: null });
  try {
    await (what === 'plan' ? client.planNow(detail.id) : client.requestDraft(detail.id));
    refresh(on);
  } catch (error) {
    changeDraft(detail.id, { asked: null });
    toast('error', reasonOf(error, 'Could not ask for it'));
  }
}

/** Copied: the list stops saying the reply is ready. The words are on the clipboard either way, so a failure is not worth a message. */
export async function copied(on: Acting) {
  const reply = readyReply(on.detail);
  if (!reply || reply.copied_at) return;
  await inboxClient(on.isDemo).markDraftCopied(on.detail.id, reply.id).then(() => refresh(on), () => undefined);
}

/** Answers the agent's question: the email goes back to it with the answer. */
export async function answer(on: Acting, picks: DecisionPick[]) {
  const { detail, isDemo, me } = on;
  const message = detail.messages.find((one) => one.id === livePlan(detail).questionOn);
  if (!message?.triage) return;
  const text = composeAnswer({ ...decisionsOf(message.triage), picks });
  await saving(on, 'Could not send the answer', async () => {
    await changeThread(isDemo, detail, { kind: 'answer', messageId: message.id, answer: { text, at: new Date().toISOString(), by: me } }, async () => {
      if (isDemo) return inboxClient(true).answerQuestion(detail.id, message.id, text);
      const outcome = await enqueue({
        kind: 'inbox-answer', action: 'answer', targets: [message.id], scope: detail.id, url: `/api/workspace/inbox/threads/${detail.id}/answer`,
        body: { message_id: message.id, answer: text }, tables: [...INBOX_TABLES], label: 'Answer', silent: true,
      }).result;
      if (outcome.status === 'failed') throw new Error(outcome.message);
      if (outcome.status === 'cancelled') throw new Error('Could not send the answer');
      return outcome;
    });
  });
}

/** "Is it really from Crest?" */
export async function senderIs(on: Acting, verdict: 'real' | 'fake') {
  const message = doubtedMessage(on.detail);
  if (!message) return;
  const client = inboxClient(on.isDemo);
  const agent = livePlan(on.detail).agent?.name ?? 'The agent';
  await saving(on, 'That did not work', async () => {
    await client.senderCheck(on.detail.id, message.id, verdict);
    toast('success', verdict === 'real' ? 'Marked as really them' : `Reported as fake. ${agent} will only suggest.`, {
      action: { label: 'Undo', onClick: () => void saving(on, 'Could not undo it', async () => { await client.senderCheck(on.detail.id, message.id, 'undo'); }) },
    });
  });
}

/** One line that failed: tried again, or let go. */
export async function settleLine(on: Acting, item: InboxPlanItem, action: 'accept' | 'dismiss') {
  const { detail, isDemo } = on;
  const handle = startThreadChange(isDemo, detail, { kind: 'plan_items', patches: [optimisticPlanItem(item, action)] });
  try {
    if (isDemo) await (action === 'accept' ? inboxClient(true).acceptPlanItem(item.id) : inboxClient(true).dismissPlanItem(item.id));
    else {
      const outcome = await actOnPlanItems(detail.id, [item], action, {}, { silent: true })!.result;
      if (outcome.status === 'failed') throw new Error(outcome.message);
    }
    handle.commit();
    refresh(on);
  } catch (error) {
    handle.rollback();
    toast('error', reasonOf(error, 'That did not go through'));
  }
}

/** Yes shows on the card with its Undo; no is never asked again. */
export async function answerHabit(on: Acting, reply: 'yes' | 'no' | null) {
  const question = planDraft(on.detail.id).habit ?? on.detail.habit;
  if (!question) return;
  await saving(on, 'Could not save it', async () => {
    await inboxClient(on.isDemo).answerHabit(question.id, reply);
    changeDraft(on.detail.id, { habit: reply === 'yes' ? question : null });
  });
}

/** Another project from the picker by the subject: the waiting plan follows, and the card says what changed. */
export async function changeProject(on: Acting, project: { id: string; name: string }) {
  const { detail, isDemo } = on;
  const client = inboxClient(isDemo);
  await saving(on, 'Could not change the project', async () => {
    const change = await changeThread(isDemo, detail, { kind: 'change_project', project: { ...project, source: 'person' } }, () => client.changeProject(detail.id, project.id));
    const undo = () => void saving(on, 'Could not undo it', async () => {
      await changeThread(isDemo, shownNow(on), projectChangeUndo(detail), () => client.undoChangeProject(detail.id, change.undo));
      changeDraft(detail.id, { note: null });
    });
    changeDraft(detail.id, { note: { text: change.note, undo } });
  });
}
