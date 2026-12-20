/** Never save an error page under the document's name. Renew a refused signed URL once. */
export async function downloadFile(url: string, name: string, renew?: () => Promise<string | undefined>, signal?: AbortSignal) {
  if (!url || url === '#') throw new Error('File unavailable');
  let response = await fetch(url, { signal });
  if (renew && [400, 401, 403, 410].includes(response.status)) {
    signal?.throwIfAborted();
    const fresh = await renew();
    signal?.throwIfAborted();
    if (fresh && fresh !== '#' && fresh !== url) response = await fetch(fresh, { signal });
  }
  if (!response.ok) throw new Error('File unavailable');
  const blob = await response.blob();
  signal?.throwIfAborted();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  try {
    link.href = objectUrl;
    link.download = name;
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    URL.revokeObjectURL(objectUrl);
  }
}
