'use client';

import { useState } from 'react';
import { asOneQuestion, datesWait, type DateQuestion } from '@/lib/date-questions';
import { useApp } from '@/lib/store';
import Modal from '@/components/ui/Modal';
import { toast } from '@/components/ui/Toast';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { friendlyDays, runDay } from '@/components/templates/run/run-words';
import { useTemplateRun } from '@/components/templates/run/useTemplateRun';
import { DelayFields, useDelayForm } from './DelayFields';
import { LaterMoves } from './LaterMoves';

/**
 * The one window that asks why other tasks have to move later, wherever the
 * edit was made: a board, a list, a task. The edit itself is saved. Several at
 * once are one question. Mounted once, in the shell.
 */
export function DateQuestionsHost() {
  const { dateQuestions } = useApp();
  return dateQuestions.length ? <Ask questions={dateQuestions} /> : null;
}

const DAYS = (days: number) => `${days} working ${days === 1 ? 'day' : 'days'} late`;
/** "Order the banner was finished 2 working days late." */
const whatHappened = ({ title, due_date, late }: DateQuestion) =>
  due_date ? `${title} is now due ${runDay(due_date)}.` : `${title} was finished${late?.days ? ` ${DAYS(late.days)}` : ' late'}.`;

function Ask({ questions }: { questions: readonly DateQuestion[] }) {
  const { answerDateQuestions, leaveDatesWaiting } = useApp();
  const runs = [...new Set(questions.map((question) => question.run_id))];
  // One piece of work: its roles can be waited on too.
  const run = useTemplateRun(runs.length === 1 ? runs[0] : null).data?.run;
  const form = useDelayForm({ pick: true });
  const [busy, setBusy] = useState(false);
  const [told, setTold] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { moves, hidden, finishes } = asOneQuestion(questions);
  const waits = questions.some(datesWait);
  const { dialog, requestClose } = useDiscardGuard(form.dirty && !busy, leaveDatesWaiting, 'The reason you wrote is not saved. Your date is.');
  const save = async () => {
    setTold(true);
    if (form.missing || !form.input || busy) return;
    setBusy(true);
    setError(null);
    try {
      await answerDateQuestions(form.input);
      toast('success', waits ? 'Later dates moved' : 'Reason saved');
    } catch (cause) {
      setError(cause instanceof Error ? friendlyDays(cause.message) : 'Could not save this. Try again.');
      setBusy(false);
    }
  };
  return (
    <>
      <Modal isOpen title={waits ? 'Move later dates' : 'Why is it later?'} onClose={requestClose} preventDismiss={busy} cancelLabel="Not now"
        primaryAction={{ label: 'Save', busy, disabled: !form.view, onClick: () => void save() }}>
        <div className="space-y-5">
          <div className="space-y-1 text-sm text-zinc-300">
            {questions.slice(0, 3).map((question) => <p key={question.task_id} className="break-words">{whatHappened(question)}</p>)}
            {questions.length > 3 && <p>And {questions.length - 3} more.</p>}
          </div>
          <LaterMoves moves={moves} hidden={hidden} finish={finishes.length === 1 ? finishes[0] : null} />
          <DelayFields form={form} run={run} disabled={busy} told={told} />
          {error && <p role="alert" className="rounded-lg bg-red-500/[0.12] px-3 py-2 text-sm text-red-300">{error}</p>}
        </div>
      </Modal>
      {dialog}
    </>
  );
}
