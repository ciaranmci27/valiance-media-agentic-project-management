/** What keeps a check right on a machine whose cores are all busy. */

/** Waits until something the app reports is so; after a minute the suite fails, naming it. */
export async function until(ready: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const started = performance.now();
  while (!(await ready())) {
    if (performance.now() - started > 60_000) throw new Error(`waited a minute for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Processor time this process has used, in ms: what some work costs, without its wait for a free core. */
export function cpuMs(): number {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
}
