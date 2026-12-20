/**
 * Who may invite whom, shared by the invite routes and the Team page menu:
 * only an Owner invites (or re-invites) an Owner, an Admin or an agent. An
 * agent can be given personal inboxes to sort, so a sign-in link for one would
 * let its holder read them.
 */
/**
 * Who may change someone's sign-in email: themselves, or an Owner. The email
 * decides who can reset the password, so anyone else changing it could take
 * the account over, and with it a personal inbox.
 */
export function canChangeSignInEmail(actorRole: string, isSelf: boolean): boolean {
  return isSelf || actorRole === 'owner';
}

export function canInviteRole(inviterRole: string, role: string): boolean {
  if (role === 'owner' || role === 'admin' || role === 'agent') return inviterRole === 'owner';
  return true;
}

/**
 * A personal agent (bound to one person, team_members.delegate_of) never
 * signs in: it works through keys its harness collects, and a login would
 * let whoever holds it act outside its person's reach. No invite, no
 * set-password link, and the Team page offers neither.
 */
export function canHaveSignIn(member: { delegate_of?: string | null }): boolean {
  return !member.delegate_of;
}

/** Why a personal agent gets no sign-in link, in the words the Team page and the API show. */
export const PERSONAL_AGENT_NO_SIGN_IN = 'A personal agent never signs in: it works through keys its harness collects.';

/** A login PM did not make (another app's user): PM never changes its email, password or links. */
export const NOT_OUR_LOGIN = 'This person signs in with an account from another app, so it is managed there.';

/**
 * A person never becomes an agent, and an agent never becomes a person: Team
 * holds people, AI Agents holds agents, and each kind's settings, keys and
 * history only make sense for that kind. Hire a new agent, or invite the
 * person, instead. Answers why a role change is refused, or null when it may go
 * ahead; both the screens' route and the v1 route ask.
 */
export function agentRoleChangeProblem(fromRole: string, toRole: string): string | null {
  if (fromRole === toRole) return null;
  if (toRole === 'agent') return 'A person can never become an agent. Choose New in AI Agents to create one.';
  if (fromRole === 'agent') return 'An agent stays an agent and cannot become a person. Invite the person to Team instead.';
  return null;
}
