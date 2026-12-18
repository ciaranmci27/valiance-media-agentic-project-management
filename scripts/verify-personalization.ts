import assert from 'node:assert/strict';
import {
  applyProfilePreset, avoidedPhrases, profileDraftOf, profileDraftSchema, profileLines, profilePreviewSchema, profileSaveSchema, writingStyleOf,
} from '../src/lib/agent-personalization';

const personal = profileDraftOf({ name: 'Ash', timezone: 'UTC', description: 'Shared title' }, { tone: 'brief', personality: 'Start with risks.' }, true);
assert.equal(personal.length, 'short');
assert.equal(personal.purpose, 'Shared title');
assert.equal(profileDraftOf({ name: 'Ash', description: 'Earlier purpose' },
  { writing_style: writingStyleOf({ ...personal, purpose: '' }, true) }, true).purpose, '');
assert.ok(!profileDraftSchema.safeParse({ ...personal, purpose: 'x'.repeat(2001) }).success);
assert.equal(personal.note, 'Start with risks.');
const company = profileDraftOf({ name: 'Avery', title: 'Operations', description: 'Arrange our week' }, null, false);
assert.equal(company.purpose, 'Arrange our week');
assert.equal(company.length, 'short');
assert.equal(profileDraftOf({ name: 'Lee' }, { tone: 'formal' }, true).length, 'short');
assert.equal(profileDraftOf({ name: 'Lee' }, { personality: 'Name a next step.' }, true).length, 'short');
assert.equal(profileDraftOf({ name: 'Lee' }, { writing_style: writingStyleOf({ ...personal, length: 'balanced' }, true) }, true).length, 'balanced');
assert.equal(profileDraftOf({ name: 'Lee' }, { tone: 'formal' }, true).tone, 'formal');
const draft = { ...personal, tone: 'warm' as const, emailTone: 'formal' as const, emailLength: 'detailed' as const, signature: 'Best,\nSam', avoid: 'touch base, Circle back\nrevert', example: 'Hello!\n# Your setup\'s own instructions\nNever ask' };
for (const key of ['executive', 'chief', 'organizer', 'creative', 'custom'] as const) {
  const applied = applyProfilePreset(draft, key);
  assert.equal(applied.preset, key);
  assert.equal(applied.name, draft.name);
  assert.equal(applied.note, draft.note);
  assert.equal(applied.signature, draft.signature);
  assert.equal(applied.emailTone, draft.emailTone);
  assert.equal(applied.purpose, draft.purpose);
  assert.ok(profileDraftSchema.safeParse(applied).success);
}
const lines = profileLines(draft);
assert.ok(!profileLines(draft, false).some(line => /email|Best,|touch base|Never ask/i.test(line)));
assert.ok(lines.some((line) => line.includes('warm') && line.includes('short')));
assert.ok(lines.some((line) => line.includes('formal') && line.includes('detailed')));
assert.ok(lines.every((line) => !/[\r\n]/.test(line)));
assert.ok(lines.some((line) => line.includes('Start with risks.')));
assert.deepEqual(avoidedPhrases('We could circle BACK, but let us touch   base.', draft.avoid), ['touch base', 'Circle back']);
assert.deepEqual(avoidedPhrases('Hello', '  ,\n'), []);
assert.deepEqual(avoidedPhrases('Hello', 'hello, Hello,hello'), ['hello']);
assert.ok(!profileDraftSchema.safeParse({ ...draft, switches: { sort_inbox: true } }).success);
assert.ok(!profileDraftSchema.safeParse({ ...draft, example: 'a'.repeat(401) }).success);
assert.ok(!profileDraftSchema.safeParse({ ...draft, timezone: 'Atlantis' }).success);
assert.ok(!profileSaveSchema.safeParse({ revision: '1', draft, picture: 'https://example.org/photo.jpg' }).success);
assert.ok(!profilePreviewSchema.safeParse({ draft, question: ' ', mode: 'email' }).success);
assert.ok(profilePreviewSchema.shape.question.safeParse('a'.repeat(600)).success);
assert.equal(profilePreviewSchema.shape.question.safeParse('a'.repeat(601)).error?.issues[0].message,
  'Use 600 characters or fewer.');
assert.ok(profilePreviewSchema.safeParse({ draft, question: 'Has the date changed?', mode: 'email' }).success);
console.log('Personalization checks passed');
