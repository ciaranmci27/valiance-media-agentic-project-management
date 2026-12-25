import { RUNTIME_PROVIDERS, type AiServerView, type RuntimeProvider, type ServerStage } from '@/lib/ai-server';

/** A provider the standard server runs, or the company's own agent software. */
export type AiChoice = RuntimeProvider | 'own';
export type Place = 'pick' | 'connect' | 'try' | 'overview' | 'finish';

/**
 * What this browser remembers between visits: the choice, and which key it
 * made. Never a secret. Where the setup stands comes from the server.
 */
export interface SetupMemory {
  choice?: AiChoice;
  model?: string;
  keyId?: string;
  /** Setup was started here and has not finished: a connected server goes on to the test. */
  active?: boolean;
}

const storageKey = (memberId: string) => `ai-setup:${memberId}`;
export const isProvider = (value: unknown): value is RuntimeProvider => typeof value === 'string' && Object.hasOwn(RUNTIME_PROVIDERS, value);

export function readMemory(memberId: string): SetupMemory {
  try {
    const saved = JSON.parse(window.localStorage.getItem(storageKey(memberId)) ?? '{}') as SetupMemory;
    const choice = saved.choice === 'own' || isProvider(saved.choice) ? saved.choice : undefined;
    const model = isProvider(choice) && RUNTIME_PROVIDERS[choice].models.some((row) => row.value === saved.model) ? saved.model : undefined;
    return { choice, model, keyId: typeof saved.keyId === 'string' ? saved.keyId : undefined, active: saved.active === true };
  } catch {
    return {};
  }
}

export function writeMemory(memberId: string, memory: SetupMemory | null) {
  try {
    if (memory) window.localStorage.setItem(storageKey(memberId), JSON.stringify(memory));
    else window.localStorage.removeItem(storageKey(memberId));
  } catch {
    // Private mode: the next visit still resumes from the server's state.
  }
}

/** The step to open on: the server's real state first, then what this browser remembers. */
export function landingPlace(stage: ServerStage, memory: SetupMemory): Place {
  if (stage === 'ready') return memory.active ? 'try' : 'overview';
  if (stage === 'none' && !memory.choice) return 'pick';
  return 'connect';
}

/** The key this browser made is gone from the workspace: a server holding it can no longer connect. */
export function keyWasRemoved(view: Pick<AiServerView, 'keys'>, memory: SetupMemory): boolean {
  return !!memory.keyId && !view.keys.some((key) => key.id === memory.keyId);
}
