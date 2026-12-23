import { addOptimistic, invalidateTables, loadRead, readSession, setReadData, type OptimisticChange, type Read } from '@/lib/query-cache';
import { holdPendingSave } from '@/components/ui/pending-saves';

/**
 * Choices that save themselves: the control shows the choice at once, the
 * write runs behind it, and nothing else on the page waits.
 *
 * Writes to one resource share a lane and run in the order they were made,
 * so a slow answer never lands over a newer choice. A failed write takes off
 * its own choice only. Lanes outlive the screen that started them.
 */
interface Job {
  run: () => Promise<void>;
  /** Joins the waiting jobs behind it into one request, when they can share one. */
  batch?: (rest: Job[]) => number;
  tables: readonly string[];
}

interface Lane { waiting: Job[]; session: number }
const lanes = new Map<string, Lane>();

async function drain(name: string, lane: Lane) {
  const release = holdPendingSave();
  const tables = new Set<string>();
  try {
    while (lane.waiting.length && lane.session === readSession()) {
      const job = lane.waiting.shift()!;
      const joined = lane.waiting.splice(0, job.batch?.(lane.waiting) ?? 0);
      for (const { tables: changed } of [job, ...joined]) changed.forEach(table => tables.add(table));
      await job.run();
    }
  } finally {
    if (lanes.get(name) === lane) lanes.delete(name);
    // Once, after the last choice: a refresh between two would only be thrown away.
    if (tables.size && lane.session === readSession()) invalidateTables([...tables]);
    release();
  }
}

function enqueue(name: string, job: Job) {
  let lane = lanes.get(name);
  if (lane && lane.session === readSession()) {
    lane.waiting.push(job);
    return;
  }
  lane = { waiting: [job], session: readSession() };
  lanes.set(name, lane);
  void drain(name, lane);
}

/** Runs a write after every earlier one in its lane. Rejects with the write's own error. */
export function inLane<T>(lane: string, write: () => Promise<T>, tables: readonly string[] = []): Promise<T> {
  return new Promise((resolve, reject) => {
    enqueue(lane, { tables, run: () => Promise.resolve().then(write).then(resolve, reject) });
  });
}

/** The server read the request and said no, so nothing was saved. Anything else may have been. */
function refused(error: unknown) {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' && status >= 400 && status < 500;
}

export interface SaveTarget<T, P> {
  read: Read<T>;
  /** What the answer looks like with the choice made. Must be idempotent. */
  apply: (data: T, patch: P) => T;
  /** Saves it and answers the whole view. */
  send: (patch: P) => Promise<T>;
  /** Joins choices made while an earlier one was saving. Leave out when each needs its own request. */
  merge?: (first: P, second: P) => P;
  /** Defaults to the read. Resources that depend on each other share one. */
  lane?: string;
  tables?: readonly string[];
  /** Other cached answers that show the choice too. */
  also?: (patch: P) => OptimisticChange;
}

interface SaveJob<T, P> extends Job {
  target: SaveTarget<T, P>;
  patch: P;
  settle: (error?: unknown) => void;
}

/** Saves a choice shown by a cached read. Resolves once it is in; rejects after taking it off again. */
export function instantSave<T, P>(target: SaveTarget<T, P>, patch: P): Promise<void> {
  const { read, apply } = target;
  const session = readSession();
  const shown = addOptimistic({ applies: key => key === read.key, apply: data => apply(data as T, patch) });
  const beside = target.also && addOptimistic(target.also(patch));
  return new Promise((resolve, reject) => {
    let joined: SaveJob<T, P>[] = [];
    const job: SaveJob<T, P> = {
      target, patch, tables: target.tables ?? [],
      batch: target.merge && (rest => {
        const end = rest.findIndex(other => {
          const next = (other as Partial<SaveJob<T, P>>).target;
          return next?.read.key !== read.key || !next.merge;
        });
        joined = rest.slice(0, end < 0 ? rest.length : end) as SaveJob<T, P>[];
        return joined.length;
      }),
      settle(error) {
        // The confirmed answer owns the choice now. Later ones stay on top.
        shown.rollback();
        if (error === undefined) { beside?.commit(); resolve(); } else { beside?.rollback(); reject(error); }
      },
      run: () => send([job, ...joined]),
    };
    const send = async (jobs: SaveJob<T, P>[]): Promise<void> => {
      try {
        const merged = jobs.slice(1).reduce((all, next) => target.merge!(all, next.patch), jobs[0].patch);
        const answer = await jobs[jobs.length - 1].target.send(merged);
        if (session === readSession()) setReadData(read, () => answer);
        jobs.forEach(each => each.settle());
      } catch (error) {
        if (refused(error) && jobs.length > 1) {
          // One refusal must not undo its neighbours: find which it was.
          for (const each of jobs) await send([each]);
          return;
        }
        // It may have been saved. Show what the server holds, not a guess.
        if (!refused(error) && session === readSession()) await loadRead(read, { force: true }).catch(() => undefined);
        jobs.forEach(each => each.settle(error));
      }
    };
    enqueue(target.lane ?? read.key, job);
  });
}
