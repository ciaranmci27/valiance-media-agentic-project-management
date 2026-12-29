/**
 * Where an agent's quote sits in an email, whatever the email did to it: a
 * plain text body wraps its lines, HTML splits a sentence over tags, and
 * quote marks and dashes come straight or curly. Pure (a tree of nodes in, a
 * place in it out), so it is tested without a browser.
 */

/** What this reads of a DOM node: an Element, a Text, or a test's own tree. */
export interface WordNode {
  nodeType: number;
  nodeName: string;
  nodeValue: string | null;
  childNodes: ArrayLike<WordNode>;
}

/** Text from one place in a tree to another, as a DOM Range takes it. */
export interface WordPlace<N extends WordNode> {
  start: { node: N; offset: number };
  end: { node: N; offset: number };
}

const TEXT_NODE = 3;
/** Never words a person reads. */
const SILENT = new Set(['STYLE', 'SCRIPT', 'TITLE', 'HEAD', 'TEMPLATE']);
/** Dropped from both sides: spaces of every kind, invisible marks, and quote marks. */
const IGNORED = /[\s\u00ad\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff"'`\u00b4\u2018-\u201f\u2032\u2033\u00ab\u00bb\u2039\u203a]/;
const DASH = /[\u2010-\u2015\u2212]/;
const WORD = /[\p{L}\p{N}]/u;
/** The shortest piece of an elided quote worth marking on its own. */
const PIECE_MIN = 12;

/** One letter as it is compared; empty when it does not count. */
function fold(char: string): string {
  if (IGNORED.test(char)) return '';
  if (DASH.test(char)) return '-';
  const lower = char.toLowerCase();
  // A letter whose lowercase is longer would shift every place after it.
  return lower.length === char.length ? lower : char;
}

const foldAll = (text: string): string => [...text.replace(/\u2026/g, '...')].map(fold).join('');

/** The quote whole, then the longest pieces of it: an agent shortens with "..." and a link shows as its site's name. */
function candidates(words: string): string[] {
  const whole = foldAll(words).replace(/^\.{3}|\.{3}$/g, '');
  const pieces = words.split(/\.{3}|\u2026|https?:\/\/\S+/).map(foldAll)
    .filter((piece) => piece.length >= PIECE_MIN && piece !== whole)
    .sort((a, b) => b.length - a.length);
  return whole.length >= 2 ? [whole, ...pieces] : [];
}

/** The first place `words` stand in `root`, or null. */
export function findWords<N extends WordNode>(root: N, words: string): WordPlace<N> | null {
  const wanted = candidates(words);
  if (!wanted.length) return null;
  let text = '';
  // For each compared letter: the text it is in, and where.
  const nodes: N[] = [];
  const offsets: number[] = [];
  const read = (node: N) => {
    if (node.nodeType === TEXT_NODE) {
      const value = node.nodeValue ?? '';
      for (let i = 0; i < value.length; i++) {
        const letters = value[i] === '\u2026' ? '...' : fold(value[i]);
        for (const letter of letters) {
          text += letter;
          nodes.push(node);
          offsets.push(i);
        }
      }
      return;
    }
    if (SILENT.has(node.nodeName.toUpperCase())) return;
    for (let i = 0; i < node.childNodes.length; i++) read(node.childNodes[i] as N);
  };
  read(root);

  /** Whether the letter beside a match belongs to the same word: "art" is not found in "start". */
  const joined = (at: number, beside: number) => {
    const node = nodes[at];
    const letter = node?.nodeValue?.[offsets[at] + beside];
    return !!letter && WORD.test(letter) && WORD.test(node.nodeValue![offsets[at]]);
  };
  for (const piece of wanted) {
    let first = -1;
    for (let at = text.indexOf(piece); at >= 0; at = text.indexOf(piece, at + 1)) {
      if (first < 0) first = at;
      if (!joined(at, -1) && !joined(at + piece.length - 1, 1)) { first = at; break; }
    }
    // Part of a word only when the quote is long enough that it cannot be anything else.
    if (first < 0 || (piece.length < PIECE_MIN && (joined(first, -1) || joined(first + piece.length - 1, 1)))) continue;
    const last = first + piece.length - 1;
    return { start: { node: nodes[first], offset: offsets[first] }, end: { node: nodes[last], offset: offsets[last] + 1 } };
  }
  return null;
}
