/**
 * Near-duplicate checks for triage plans. Pure, so the fixtures test them
 * directly.
 *
 * - Task titles: case, punctuation, small words and plural endings never
 *   count, nor small numbers (a digest's "down 12%" one day, "down 9%" the
 *   next). Two titles match when they share at least three quarters of their
 *   words, or when every word of a title with three or more is in the other
 *   ("Investigate Amazon margin differences" inside "Investigate Amazon and
 *   Walmart.com margin differences"). Titles that differ in what they are
 *   about ("... Amazon margin ..." and "... Walmart.com margin ...") do not.
 * - Comments: the same text once case, spacing, punctuation, clock times and
 *   dates (the time an alert names) are set aside; amounts and ids still count.
 */

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'for', 'to', 'in', 'on', 'at', 'by', 'with', 'from', 'about', 'into', 'as',
  'is', 'are', 'be', 'it', 'its', 'this', 'that', 're', 'fw', 'fwd', 'com', 'net', 'org', 'io',
]);

function stem(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/** The words of a title that say what it is about. */
export function titleWords(title: string): Set<string> {
  const words = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').split(' ')
    .filter((word) => word && !STOP_WORDS.has(word) && !/^\d{1,2}$/.test(word))
    .map(stem);
  return new Set(words);
}

/** Two task titles name the same work. */
export function sameWork(a: string, b: string): boolean {
  const left = titleWords(a);
  const right = titleWords(b);
  if (left.size < 2 || right.size < 2) return left.size > 0 && left.size === right.size && [...left].every((w) => right.has(w));
  const shared = [...left].filter((word) => right.has(word)).length;
  const union = left.size + right.size - shared;
  if (shared / union >= 0.75) return true;
  const smaller = Math.min(left.size, right.size);
  return smaller >= 3 && shared === smaller;
}

/** The first title in `open` that names the same work as `title`, or null. */
export function findSameWork<T extends { title: string }>(title: string, open: readonly T[]): T | null {
  return open.find((row) => sameWork(title, row.title)) ?? null;
}

const MONTHS = '(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*';

/**
 * Clock times and dates set aside ("at 14:00 UTC", "2:00 PM", "2026-10-06",
 * "10/06/2026", "Oct 6, 2026"), every other number kept: an amount or an
 * invoice number says what happened.
 */
export function withoutTimesAndDates(text: string): string {
  return text.toLowerCase()
    .replace(/\b\d{4}-\d{2}-\d{2}(t[\d:.]+z?)?\b/g, ' {date} ')
    .replace(/\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b/g, ' {date} ')
    .replace(new RegExp(String.raw`\b${MONTHS}\.? \d{1,2}(st|nd|rd|th)?(,? \d{4})?\b`, 'g'), ' {date} ')
    .replace(new RegExp(String.raw`\b\d{1,2}(st|nd|rd|th)? ${MONTHS}\.?( \d{4})?\b`, 'g'), ' {date} ')
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?( ?[ap]\.?m\.?)?/g, ' {time} ')
    .replace(/\b\d{1,2} ?[ap]\.?m\b\.?/g, ' {time} ');
}

/** A comment's text with case, spacing, punctuation, clock times and dates set aside. */
export function commentKey(text: string): string {
  return withoutTimesAndDates(text).replace(/[^a-z0-9{}$€£]+/g, ' ').trim();
}
