import { heldReceipt, isSensitiveWrite } from './agent-write-preview';
import { reviewRoute } from './agent-write-targets';

/**
 * The words for an answer that does something: a question or approval that
 * carries an action from the app's whitelist (src/lib/api/question-actions.ts).
 * The app composes them from the action's type and details, never from the
 * agent's own text, so the person answering reads exactly what their choice
 * will do before they tap it ("Approving turns time tracking on for Acme
 * Site."). Pure, so the server, the screens and the demo say the same thing.
 */

export interface ActionForWords {
  type: string;
  details: Record<string, unknown>;
  /** The answer that does it: an approval's approve, or one of a question's choices. */
  on_choice: string;
}

export interface ActionWordsContext {
  /** An approval reads "Approving ...", a question "Choosing "Yes" ...". */
  approval: boolean;
  /** The project the action changes, when the reader may see its name; null names it without one. */
  projectName: string | null;
  /** The person an action is for (assistant.create), when known. */
  personName?: string | null;
}

/** What the action does, as "turns ..." (does) and "turn ..." (do). */
function effect(action: ActionForWords, projectName: string | null, personName?: string | null): { does: string; do: string } {
  if (action.type === 'assistant.create') {
    const who = personName ?? 'this person';
    return { does: `gives ${who} their own assistant`, do: `give ${who} their own assistant` };
  }
  // An agent's held write: its name and what it does come from the app (lib/api/write-risk.ts), never the agent.
  if (action.type === 'agent.write') {
    const agent = typeof action.details.agent_name === 'string' && action.details.agent_name.trim() ? action.details.agent_name.trim() : 'the agent';
    // Correct old sensitive summaries that named the parent. Other writes
    // can share a route and have different effects based on the request body.
    const { method, path } = action.details;
    const route = isSensitiveWrite(action) && typeof method === 'string' && typeof path === 'string'
      ? reviewRoute(method, path) : null;
    const does = heldReceipt(action.details) ?? route?.action
      ?? (typeof action.details.does === 'string' && action.details.does.trim() ? action.details.does.trim() : 'make this change');
    return { does: `lets ${agent} ${does}`, do: `let ${agent} ${does}` };
  }
  if (action.type === 'agent.autonomy') {
    const agent = typeof action.details.agent_name === 'string' && action.details.agent_name.trim() ? action.details.agent_name.trim() : 'the agent';
    return { does: `lets ${agent} work fully on its own`, do: `let ${agent} work fully on its own` };
  }
  const place = projectName ?? 'a project you cannot open';
  if (action.type === 'project.update') {
    if (action.details.time_tracking_enabled === true) return { does: `turns time tracking on for ${place}`, do: `turn time tracking on for ${place}` };
    if (action.details.time_tracking_enabled === false) return { does: `turns time tracking off for ${place}`, do: `turn time tracking off for ${place}` };
    return { does: `changes ${place}`, do: `change ${place}` };
  }
  return { does: 'changes something in the app', do: 'change something in the app' };
}

const answering = (action: ActionForWords, approval: boolean) => (approval ? 'Approving' : `Choosing "${action.on_choice}"`);

/** The one sentence shown on the choice that acts: "Approving turns time tracking on for Acme Site." */
export function actionSentence(action: ActionForWords, context: ActionWordsContext): string {
  return `${answering(action, context.approval)} ${effect(action, context.projectName, context.personName).does}.`;
}

/** Why the reader may not do it, in plain words, from the server's reason. */
function whyNot(reason: string | undefined, projectName: string | null): string {
  if (reason === 'needs projects.manage') return 'you cannot manage projects';
  if (reason === 'project out of reach') return projectName ? `you are not on ${projectName}` : 'you are not on that project';
  if (reason === 'not active') return 'your account is not active';
  if (reason === 'owner only') return 'only an Owner can';
  if (reason === 'agents off') return 'AI agents are off';
  if (reason === 'needs assistants.provision') return 'your key cannot give people assistants';
  if (reason === 'not a manager') return 'you do not manage this agent';
  if (reason === 'needs agents.autonomy') return 'you cannot let agents work fully on their own';
  if (reason === 'people only') return 'only a person can';
  if (reason?.startsWith('needs ')) return 'you do not have the permission this change needs';
  return 'you are not allowed to';
}

/**
 * Said instead, to a reader who may answer but cannot do the action: the
 * choice that does it is off for them ("You cannot turn time tracking on for
 * Acme Site (you cannot manage projects), so approving is not open to you.").
 */
export function actionCannotSentence(action: ActionForWords, context: ActionWordsContext & { reason?: string }): string {
  const choice = context.approval ? 'approving' : `choosing "${action.on_choice}"`;
  return `You cannot ${effect(action, context.projectName, context.personName).do} (${whyNot(context.reason, context.projectName)}), so ${choice} is not open to you.`;
}

/** Text reduced to its words, so a sentence still matches after a chat app's quotes, case or punctuation. */
export function plainWords(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Whether a message shows the sentence, word for word (quotes, case and punctuation aside). */
export function showsSentence(message: string, sentence: string): boolean {
  const want = plainWords(sentence);
  return want.length > 0 && ` ${plainWords(message)} `.includes(` ${want} `);
}
