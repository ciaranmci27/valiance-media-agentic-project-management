import assert from 'node:assert/strict';
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useCommentDraft, useTaskDrafts } from '@/components/tasks/useCommentDraft';

// Drive one mounted hook through parent, subtask and member switches.
function DraftSwitch() {
  const [step, advance] = useState(0);
  const draft = useCommentDraft(step === 1 || step === 6 ? 'child' : 'parent', step === 2 ? 'another' : 'me');
  switch (step) {
    case 0: draft.change('reply'); break;
    case 1:
      assert.equal(draft.text, '');
      assert.equal(draft.dirty, true, 'Closing a clean child would lose the parent reply');
      break;
    case 2:
      assert.equal(draft.text, '');
      assert.equal(draft.dirty, false, 'Another member has no drafts');
      break;
    case 3:
      assert.equal(draft.text, 'reply');
      draft.discard();
      break;
    case 4:
      assert.equal(draft.dirty, false);
      draft.change('original', 'comment');
      break;
    case 5:
      assert.equal(draft.dirty, false, 'Opening an editor alone should not prompt');
      draft.change('');
      break;
    case 6:
      assert.equal(draft.dirty, true, 'Clearing an existing comment is an edit');
      break;
    case 7:
      assert.equal(draft.id, 'comment');
      draft.change('original');
      break;
    default:
      assert.equal(draft.dirty, false);
      return null;
  }
  advance(step + 1);
  return null;
}

renderToStaticMarkup(createElement(DraftSwitch));
// The signed-in host stays mounted through Back, loading and dock changes.
function PeekDrafts() {
  const [step, advance] = useState(0);
  const id = ['parent', 'child', undefined, 'loading', 'parent', 'child', 'parent'][step];
  const { reply, edit, discardAll } = useTaskDrafts(id, 'me');
  switch (step) {
    case 0:
      reply.change('unsent');
      edit.change('original', 'comment');
      break;
    case 1:
      reply.change('child reply');
      break;
    case 2:
    case 3:
      assert.equal(reply.text, '', 'A closed or loading peek shows no previous text');
      break;
    case 4:
      assert.equal(reply.text, 'unsent', 'Reopening the task restores its reply');
      assert.equal(edit.id, 'comment');
      edit.change('correction');
      break;
    case 5:
      assert.equal(reply.text, 'child reply');
      assert.equal(edit.dirty, true, 'The hidden correction still needs confirmation');
      discardAll();
      break;
    default:
      assert.equal(reply.dirty || edit.dirty, false);
      assert.equal(reply.text, '');
      assert.equal(edit.id, undefined, 'Confirmed discard clears every task and editor');
      return null;
  }
  advance(step + 1);
  return null;
}

renderToStaticMarkup(createElement(PeekDrafts));
console.log('Task comment draft switching passed');
