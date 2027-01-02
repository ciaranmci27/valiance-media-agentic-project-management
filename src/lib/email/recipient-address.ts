/**
 * One plain address out of what someone typed or pasted ("ann@x.com", <ann@x.com> and mailto:ann@x.com all mean
 * ann@x.com), else null. The mail library leaves out an address it can't read and still reports the send as done.
 */
export function recipientAddress(typed: string | null | undefined): string | null {
  if (!typed || typed.length > 400) return null;
  const marks = /^["'\u2018\u2019\u201c\u201d<>([,;\s]+|["'\u2018\u2019\u201c\u201d<>)\],;.\s]+$/g;
  const address = typed.replace(marks, '').replace(/^mailto:/i, '').replace(marks, '');
  return /^[^\s@,;:<>"()[\]\\]+@[^\s@,;:<>"()[\]\\.]+(\.[^\s@,;:<>"()[\]\\.]+)+$/.test(address) ? address : null;
}
