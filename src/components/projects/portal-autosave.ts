type Field = 'accent_color' | 'welcome_message';
type Patch = Partial<Record<Field, string>>;

/** One queue per open project. Keep edits made while a previous save is in flight. */
export function createPortalAutosave(save: (patch: Patch) => Promise<void> | void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let draft: Patch = {};
  let saving = false;

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (saving || !Object.keys(draft).length) return;
    const patch = draft;
    draft = {};
    saving = true;
    // The store handles errors, including restoring the previous settings.
    void Promise.resolve(save(patch)).finally(() => {
      saving = false;
      if (!timer) flush();
    });
  }

  return {
    edit(field: Field, value: string) {
      draft[field] = value;
      clearTimeout(timer);
      timer = setTimeout(flush, 500);
    },
    pending: (field: Field) => field in draft,
    flush,
  };
}
