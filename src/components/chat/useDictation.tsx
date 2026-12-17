'use client';

import { useCallback, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { AudioLines, Mic, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { browserSpeech, dictatedDraft, speechError, speechText, type DictationSelection, type SpeechInput } from '@/lib/chat/dictation';

const subscribe = () => () => {};
const supported = () => !!browserSpeech();
const server = () => false;
const IDLE_MS = 30_000;
const FINISH_MS = 2_000;

type Stage = 'intro' | 'starting' | 'listening' | 'finishing' | { error: string } | null;
interface Take {
  input: SpeechInput;
  original: DictationSelection;
  latest: string;
  heard: boolean;
  finishing: boolean;
  timer?: number;
}

/** Only the current microphone session can edit its draft. A manual edit or
 * Send keeps exactly the visible words. Finishing with the mic gives the
 * browser a moment to deliver final words. Neither path sends a message. */
export function useDictation({ box, scope, memberId, text, setText, setCaret }: {
  box: RefObject<HTMLTextAreaElement | null>;
  scope: string | null;
  memberId: string | null;
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  setCaret: (caret: number) => void;
}) {
  const available = useSyncExternalStore(subscribe, supported, server);
  const active = useRef<Take | null>(null);
  const selection = useRef<DictationSelection | null>(null);
  const mic = useRef<HTMLButtonElement>(null);
  const notice = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<Stage>(null);
  const listening = stage === 'starting' || stage === 'listening' || stage === 'finishing';
  const noticeId = useId();
  const noticeKey = `pm:dictation-notice:1:${memberId}`;

  const close = useCallback((error?: string) => {
    const take = active.current;
    active.current = null;
    if (take) {
      window.clearTimeout(take.timer);
      take.input.onstart = take.input.onend = take.input.onresult = take.input.onerror = null;
      try { take.input.abort(); } catch { /* Already ended. */ }
    }
    setStage(error ? { error } : null);
  }, []);

  // A closed dock can stay mounted. Switching agents, parking the panel or
  // switching between a draft and a queued edit must release the microphone.
  useLayoutEffect(() => () => {
    selection.current = null;
    close();
  }, [scope, close]);
  useLayoutEffect(() => {
    if (!listening) return;
    const stop = () => close();
    const hide = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', stop);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', stop);
    };
  }, [listening, close]);
  useLayoutEffect(() => {
    // A final result and the browser's end event can arrive in the same render.
    const next = selection.current;
    selection.current = null;
    if (next?.text === text) box.current?.setSelectionRange(next.start, next.end);
    if (stage === 'intro' && mic.current?.matches(':focus-visible')) {
      notice.current?.querySelector('button')?.focus({ preventScroll: true });
    }
  }, [text, stage, box]);

  const cancel = () => {
    const take = active.current;
    close();
    if (!take) return;
    selection.current = take.original;
    setText(take.original.text);
    setCaret(take.original.start);
  };

  const start = () => {
    const Engine = browserSpeech();
    const field = box.current;
    if (!scope || !field || !Engine || active.current || document.hidden) return;
    if (notice.current?.contains(document.activeElement)) mic.current?.focus({ preventScroll: true });
    const original = { text, start: field.selectionStart, end: field.selectionEnd };
    try {
      const input = new Engine();
      const take: Take = { input, original, latest: text, heard: false, finishing: false };
      active.current = take;
      const done = () => {
        if (active.current === take) close(take.heard ? undefined : speechError('no-speech'));
      };
      const timeout = (ms: number) => {
        window.clearTimeout(take.timer);
        take.timer = window.setTimeout(done, ms);
      };
      input.lang = navigator.language || document.documentElement.lang;
      input.interimResults = true;
      input.continuous = true;
      input.onstart = () => {
        if (active.current !== take || take.finishing) return;
        setStage('listening');
        timeout(IDLE_MS);
      };
      input.onresult = ({ results }) => {
        if (active.current !== take) return;
        const words = speechText(results);
        // Browsers can withdraw interim results, including the only phrase.
        if (!words && !take.heard) return;
        const next = dictatedDraft(original, words);
        const previous = take.latest;
        take.heard = !!words;
        take.latest = next.text;
        const range = words ? { text: next.text, start: next.caret, end: next.caret } : original;
        selection.current = range;
        setText(current => current === previous ? next.text : current);
        setCaret(range.start);
        if (!take.finishing) timeout(IDLE_MS);
      };
      input.onend = done;
      input.onerror = event => {
        if (active.current === take) close(speechError(event.error));
      };
      setStage('starting');
      timeout(IDLE_MS);
      input.start();
      try { localStorage.setItem(noticeKey, 'seen'); } catch { /* Show the notice again without storage. */ }
    } catch {
      close(speechError('unavailable'));
    }
  };

  const toggle = () => {
    const take = active.current;
    if (!take) {
      if (stage === 'intro') { close(); return; }
      try { if (localStorage.getItem(noticeKey)) { start(); return; } } catch { /* Explain before listening. */ }
      setStage('intro');
      return;
    }
    if (stage === 'starting' || take.finishing) { close(); return; }
    setStage('finishing');
    take.finishing = true;
    window.clearTimeout(take.timer);
    take.timer = window.setTimeout(() => { if (active.current === take) close(); }, FINISH_MS);
    try { take.input.stop(); } catch { close(); }
  };

  const show = available && !!scope;
  const label = stage === 'starting' ? 'Starting microphone…' : stage === 'listening' ? 'Listening…'
    : stage === 'finishing' ? 'Finishing dictation…' : stage === 'intro'
      ? 'Your browser may send audio to its speech service. Review the text before sending.'
      : stage?.error;
  return {
    listening, cancel, close, open: !!stage,
    notice: show && label && (
      <div ref={notice} className="flex items-center gap-2 pl-3.5 pr-2 pt-1.5 text-xs text-zinc-400">
        <span role="status" id={noticeId} className="flex-1">{label}</span>
        {stage === 'intro' && (
          <Button type="button" size="sm" variant="secondary" aria-label="Start dictation" aria-describedby={noticeId}
            onPointerDown={event => event.preventDefault()} onClick={start}>Start</Button>
        )}
        <IconButton size="sm" label={listening ? 'Cancel dictation' : 'Dismiss dictation notice'} icon={<X />}
          onPointerDown={event => event.preventDefault()} onClick={cancel} />
      </div>
    ),
    button: show && (
      <IconButton ref={mic} label={listening ? 'Finish dictation' : 'Dictate message'}
        icon={listening ? <AudioLines className="motion-safe:animate-pulse" /> : <Mic />}
        active={listening} aria-describedby={label ? noticeId : undefined}
        className={listening ? 'bg-brand-500/15! text-brand-300!' : undefined}
        onPointerDown={event => event.preventDefault()} onClick={toggle} />
    ),
  };
}
