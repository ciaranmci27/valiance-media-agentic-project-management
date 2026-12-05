/**
 * Whose tasks a project's Tasks tab opens on (lib/board-default): everyone,
 * Owners included, opens on their own; a person's choice for the project wins,
 * then their last choice on any project, and a link that names the filter
 * wins over all of them. Pure logic; nothing touches a database.
 *
 *   npm run -s test:board-default
 */
import { boardLastChoiceKey, boardScopeKey, initialAssigneeFilter, isBoardScope, scopeOfFilter } from '@/lib/board-default';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}
const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

const me = 'member-me';
const open = (over: Partial<Parameters<typeof initialAssigneeFilter>[0]>) =>
  initialAssigneeFilter({ memberId: me, stored: null, lastChoice: null, url: null, ...over });

check('a Member opens on their own tasks', same(open({}), [me]), open({}));
check('anyone with no choice yet opens on their own tasks, Owners and Admins too', same(open({}), [me]));
check('a person who chose everyone here keeps it', same(open({ stored: 'everyone' }), []));
check('their last choice anywhere is the default for a new project', same(open({ lastChoice: 'everyone' }), []));
check('this project\'s choice wins over the last choice elsewhere', same(open({ stored: 'mine', lastChoice: 'everyone' }), [me]));
check('a link wins over the last choice', same(open({ lastChoice: 'everyone', url: 'me' }), [me]));
check('a link for everyone wins over the stored choice', same(open({ stored: 'mine', url: 'all' }), []));
check('a link for me wins over the stored choice', same(open({ stored: 'everyone', url: 'me' }), [me]));
check('a link naming people opens on them', same(open({ url: 'a,b' }), ['a', 'b']));
check('an empty link value is no link', same(open({ url: '' }), [me]));
check('no member yet means everyone', same(open({ memberId: null }), []));

check('only me is Mine', scopeOfFilter([me], me) === 'mine');
check('no filter is Everyone', scopeOfFilter([], me) === 'everyone');
check('someone else is neither', scopeOfFilter(['other'], me) === null);
check('me and someone else is neither', scopeOfFilter([me, 'other'], me) === null);
check('the last choice is kept per member, apart from any project', boardLastChoiceKey('m1') !== boardLastChoiceKey('m2') && boardLastChoiceKey('m1') !== boardScopeKey('m1', 'p1'));
check('the choice is kept per member and project', boardScopeKey('m1', 'p1') !== boardScopeKey('m1', 'p2') && boardScopeKey('m1', 'p1') !== boardScopeKey('m2', 'p1'));
check('an old or hand-edited saved value is ignored', !isBoardScope('all') && isBoardScope('mine'));

if (failures.length) {
  console.error(`board default: ${passed} checks passed, ${failures.length} failed:`);
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}
console.log(`board default: ${passed} checks passed.`);
