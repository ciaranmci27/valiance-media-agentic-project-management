/** A draft keeps its id across retries, including an ambiguous network failure. */
export function createPortalSubmission() {
  let id: string | undefined;
  let pending = false;
  return {
    discard() { id = undefined; },
    async save(write: (id: string) => Promise<void>, reset: () => void) {
      if (pending) return;
      pending = true;
      try {
        id ??= crypto.randomUUID();
        await write(id);
        id = undefined;
        reset();
      } finally {
        pending = false;
      }
    },
  };
}
