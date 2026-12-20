'use client';

import { useEffect, useRef, useState } from 'react';
import { profileCards } from './ProfileLayout';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { RadioGroup } from '@/components/ui/inputs/RadioGroup';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { workspaceApi, WorkspaceApiError } from '@/lib/agent-workspace';
import { profileLines, profilePreviewSchema, type ProfileDraft, type ProfileView } from '@/lib/agent-personalization';

type Preview = { id: string; state: 'pending' | 'ready' | 'failed'; answer: string | null };
type Mode = 'chat' | 'email';

export function ProfilePreview({ view, draft, blocked, isDemo, allowEmail }: {
  view: ProfileView;
  draft: ProfileDraft;
  blocked: boolean;
  isDemo: boolean;
  allowEmail: boolean;
}) {
  const [mode, setMode] = useState<Mode>('chat');
  const [question, setQuestion] = useState('The launch moved to Friday. How would you tell the team?');
  const [expanded, setExpanded] = useState(false);
  const [result, setResult] = useState<{ input: string; pending?: boolean; answer?: string; error?: string }>();
  const request = useRef<AbortController | null>(null);
  const input = JSON.stringify({ draft, question, mode });
  const questionError = profilePreviewSchema.shape.question.safeParse(question).error?.issues[0]?.message;
  const unavailable = isDemo ? 'Live previews are off in the demo.'
    : !view.can_edit ? 'Only editors can run a live preview.'
    : !view.preview.available ? view.preview.reason || 'Live preview is unavailable.' : null;

  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, []);

  async function preview() {
    if (request.current || blocked || unavailable || questionError) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const url = `/api/workspace/agents/${view.agent_id}/profile/previews`;
    setResult({ input, pending: true });
    const deadline = window.setTimeout(() => controller.abort(), 130_000);
    try {
      let job = await workspaceApi<Preview>(url, { method: 'POST', body: { draft, question, mode }, signal });
      while (job.state === 'pending' && !signal.aborted) {
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(done, 2500);
          function done() {
            window.clearTimeout(timer);
            signal.removeEventListener('abort', done);
            resolve();
          }
          signal.addEventListener('abort', done, { once: true });
        });
        signal.throwIfAborted();
        job = await workspaceApi<Preview>(`${url}/${job.id}`, { signal });
      }
      signal.throwIfAborted();
      if (job.state !== 'ready' || !job.answer) {
        setResult({ input, error: 'No reply arrived. Your provider may still count this request. Check the AI server before trying again.' });
      } else {
        setResult({ input, answer: job.answer });
      }
    } catch (error) {
      if (request.current === controller) {
        setResult({ input, error: error instanceof WorkspaceApiError ? error.message
          : 'The preview stopped waiting. The request may still count toward AI usage.' });
      }
    } finally {
      window.clearTimeout(deadline);
      if (request.current === controller) request.current = null;
    }
  }

  return (
    <Card {...profileCards.preview} fill
      action={<Button type="button" variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Hide guidance' : 'Show guidance'}
      </Button>}>
      <div className="space-y-3">
        {expanded && (
          <ul className="list-disc space-y-2 rounded-lg bg-white/[0.04] p-4 pl-8 text-xs leading-relaxed text-zinc-300">
            {profileLines(draft, allowEmail).map((line, index) => <li key={index} className="whitespace-pre-wrap [overflow-wrap:anywhere]">{line}</li>)}
          </ul>
        )}
        {allowEmail && <RadioGroup<Mode> label="Preview a reply" orientation="horizontal" value={mode} onChange={setMode}
          options={[{ value: 'chat', label: 'Chat' }, { value: 'email', label: 'Email' }]} />}
        <Textarea label="Sample request" value={question} onChange={setQuestion} error={questionError} rows={3} maxLength={600} showCharCount />
        <p className="text-xs leading-relaxed text-zinc-400">
          {unavailable || 'Each preview sends this draft and request to the AI model and counts toward usage. It uses no tools or memory and sends no messages.'}
        </p>
        <Button type="button" variant="secondary" size="sm" onClick={preview}
          disabled={!!unavailable || blocked || !!questionError || result?.pending}
          icon={result?.pending ? <Loader2 size={14} className="motion-safe:animate-spin" aria-hidden /> : undefined}>
          {result?.pending ? 'Waiting for reply' : 'Run live preview'}
        </Button>
        <div role="status" className="space-y-2 text-xs text-zinc-400">
          {result?.pending && <p>Allow up to 130 seconds.</p>}
          {result && (result.pending || result.answer) && result.input !== input && <p>This preview uses earlier settings or text.</p>}
          {result?.error && <p className="text-red-300">{result.error}</p>}
          {result?.answer && <p className="whitespace-pre-wrap rounded-lg bg-white/[0.04] p-4 text-sm leading-relaxed text-zinc-200 [overflow-wrap:anywhere]">{result.answer}</p>}
        </div>
      </div>
    </Card>
  );
}
