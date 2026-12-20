export async function checkTaskLink(
  lookup: () => PromiseLike<{ data: unknown; error: unknown }>,
  refresh: () => Promise<void>,
) {
  try {
    const { data, error } = await lookup();
    if (error) return 'failed';
    if (!data) return 'missing';
    await refresh();
    return 'refreshed';
  } catch {
    return 'failed';
  }
}
