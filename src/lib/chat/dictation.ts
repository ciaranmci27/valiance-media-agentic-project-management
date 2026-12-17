/** The browser can revise any unfinished words. Rebuild from the selection
 * at the start of dictation so revisions never append a second copy. */
export type DictationSelection = { text: string; start: number; end: number };
type Results = ArrayLike<ArrayLike<{ transcript: string }>>;

function space(left: string, right: string) {
  if (!left || !right || /[\s([{‘“]$/u.test(left) || /^[\s,.;:!?…)\]}’”]/u.test(right)) return '';
  // A pause between segments is not necessarily a word boundary.
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]$/u.test(left)
    && /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(right)) return '';
  return ' ';
}

export function speechText(results: Results) {
  let words = '';
  for (let i = 0; i < results.length; i++) {
    const part = results[i][0]?.transcript.trim();
    if (part) words += space(words, part) + part;
  }
  return words;
}

export function dictatedDraft(original: DictationSelection, words: string) {
  if (!words) return { text: original.text, caret: original.end };
  const left = original.text.slice(0, original.start);
  const right = original.text.slice(original.end);
  const typed = left + space(left, words) + words;
  return { text: typed + space(typed, right) + right, caret: typed.length };
}

// Both names ship in browsers. TypeScript's DOM library only defines results.
export interface SpeechInput {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onresult: ((event: { results: Results }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechConstructor = new () => SpeechInput;

export function browserSpeech() {
  if (typeof window === 'undefined' || !window.isSecureContext) return undefined;
  const browser = window as Window & { SpeechRecognition?: SpeechConstructor; webkitSpeechRecognition?: SpeechConstructor };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

export function speechError(reason: string) {
  switch (reason) {
    case 'not-allowed': return 'Allow microphone access in your browser settings, then try again.';
    case 'audio-capture': return 'Check that your microphone is connected and available.';
    case 'no-speech': return 'No speech detected. Try speaking closer to the microphone.';
    case 'network': return 'The speech service couldn’t connect. Check your connection and try again.';
    case 'language-not-supported': return 'Your browser can’t dictate in this language. Try your keyboard’s microphone.';
    default: return 'Browser dictation is unavailable. Try your keyboard’s microphone.';
  }
}
