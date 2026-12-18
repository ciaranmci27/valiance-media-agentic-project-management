import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { types } from '@electric-sql/pglite';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import type { ProfileView } from '../src/lib/agent-personalization';

async function verify() {
  const db = await createFullSchemaDatabase();
  // PostgREST returns microseconds. JS Date would truncate the legacy update's revision.
  db.parsers[types.TIMESTAMPTZ] = (value) => value;
  const photos = new Set<string>();
  let race = '';
  let stored = Buffer.alloc(0);
  const server = await startFakePostgrest(db, {
    strictColumns: true,
    handle: async (request, response, url) => {
      if (!url.pathname.startsWith('/storage/v1/object/')) return false;
      const text: Buffer[] = [];
      for await (const part of request) text.push(part);
      const path = url.pathname.slice('/storage/v1/object/pm-avatars/'.length);
      response.setHeader('Content-Type', 'application/json');
      if (request.method === 'POST') {
        assert.match(path, /^team\/[a-f0-9-]{36}\/[a-f0-9-]{36}\.(jpg|png)$/);
        stored = Buffer.concat(text);
        assert.ok(!photos.has(path));
        photos.add(path);
        if (race) await db.query("UPDATE pm.team_members SET title='Changed elsewhere' WHERE id=$1", [race]);
        response.end(JSON.stringify({ Key: path }));
      } else {
        assert.equal(request.method, 'DELETE');
        if (url.pathname.endsWith('/pm-avatars')) {
          for (const file of JSON.parse(Buffer.concat(text).toString()).prefixes) photos.delete(file);
        }
        response.end('[]');
      }
      return true;
    },
  });
  try {
    Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key' });
    const first = async (sql: string, values: unknown[] = []) => (await db.query(sql, values)).rows[0] as Record<string, string>;
    assert.equal((await first("SELECT has_column_privilege('authenticated','pm.assistant_preferences','writing_style','select') AS allowed")).allowed, false);
    const member = async (name: string, role: string, owner: string | null = null) =>
      (await first("INSERT INTO pm.team_members (name,email,role,delegate_of,timezone) VALUES ($1,$2,$3,$4,$5) RETURNING id",
        [name, name + '@example.com', role, owner, role === 'agent' ? 'UTC' : 'America/Phoenix'])).id;
    const key = async (id: string, scopes: string[]) => {
      const secret = 'pk_live_' + randomUUID().replaceAll('-', '');
      await db.query(`INSERT INTO pm.api_keys(name,key_prefix,key_hash,team_member_id,scopes,permissions)
        VALUES ('Test','pk_live',$1,$2,$3,'scoped')`, [createHash('sha256').update(secret).digest('hex'), id, scopes]);
      return secret;
    };
    const me = await member('Parker', 'member');
    const owner = await member('Owner', 'owner');
    const personal = await member('Personal', 'agent', me);
    const company = await member('Company', 'agent');
    const mine = await key(me, ['tasks.manage_assigned']);
    const manager = await key(owner, ['team.manage']);
    const other = await key(owner, ['tasks.manage_all']);
    await db.query(`INSERT INTO pm.assistant_preferences(agent_id, tone, switches, setup)
      VALUES ($1,'brief','{"sort_inbox":true}','{"done":true}')`, [personal]);
    const { GET, PATCH } = await import('../src/app/api/v1/agents/[id]/profile/route');
    async function call(apiKey: string, id: string, status = 200, body?: unknown): Promise<ProfileView> {
      const res = await (body ? PATCH : GET)(new NextRequest('http://localhost/api/v1/agents/' + id + '/profile', {
        method: body ? 'PATCH' : 'GET', headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      }), { params: Promise.resolve({ id }) });
      const json = await res.json();
      assert.equal(res.status, status, JSON.stringify(json.error));
      return json.data;
    }
    const legacyPurpose = 'Plan the next steps. '.repeat(60).trim();
    await db.query('UPDATE pm.team_members SET description=$1 WHERE id=$2', [legacyPurpose, personal]);
    const legacy = await call(mine, personal);
    assert.equal(legacy.draft.purpose, legacyPurpose);
    assert.equal((await call(manager, personal)).draft.purpose, '');
    const view = await call(mine, personal, 200, { draft: legacy.draft, revision: legacy.revision });
    assert.equal(view.draft.purpose, legacyPurpose);
    assert.equal(view.draft.timezone, 'America/Phoenix');
    assert.equal(view.draft.length, 'short');
    assert.equal(view.can_edit_style, true);
    const draft = { ...view.draft, name: 'Jo', purpose: 'My private purpose', note: 'Stay focused', example: 'A private example', emailTone: 'formal' };
    const body = { draft, revision: view.revision };
    await call(mine, personal, 403, { ...body, draft: { ...draft, timezone: 'UTC' } });
    await call(mine, personal, 422, { ...body, picture: 'data:image/jpeg;base64,ZmFrZQ==' });
    await call(mine, personal, 422, { ...body, draft: { ...draft, switches: {} } });
    const saved = await call(mine, personal, 200, body);
    assert.deepEqual(saved.draft, draft);
    await call(mine, personal, 409, body);
    const admin = await call(manager, personal);
    assert.equal(admin.can_edit_style, false);
    assert.ok(!JSON.stringify(admin).includes('private'));
    await call(manager, personal, 403, { revision: admin.revision, draft });
    await call(manager, personal, 200, { revision: admin.revision, draft: { ...admin.draft, title: 'Assistant' } });
    const afterIdentity = await call(mine, personal);
    assert.deepEqual(afterIdentity.draft, { ...draft, title: 'Assistant' });
    assert.deepEqual(await first('SELECT switches, setup FROM pm.assistant_preferences WHERE agent_id = $1', [personal]), {
      switches: { sort_inbox: true }, setup: { done: true },
    });
    assert.ok(!JSON.stringify(await db.query('SELECT * FROM pm.api_audit_log WHERE entity_id=$1', [personal])).includes('private'));
    await call(other, personal, 403);
    await call(mine, company, 403);
    const office = await call(manager, company);
    assert.equal(office.can_edit_timezone, true);
    const changed = { ...office.draft, role: 'reviewer', timezone: 'Europe/Oslo', purpose: 'Review briefs', tone: 'casual' };
    const edited = await call(manager, company, 200, { draft: changed, revision: office.revision });
    assert.deepEqual(edited.draft, changed);

    // Follow the saved voice through both the host handoff and the member's own context.
    const { buildContextPack } = await import('../src/lib/api/agent-context');
    const { profileLines } = await import('../src/lib/agent-personalization');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const { getServiceClient } = await import('../src/lib/api/supabase-service');
    const service = getServiceClient();
    async function pack(person: string, agent: string, scopes: string[]) {
      const access = (await resolveMemberAccess(service, person))!;
      return buildContextPack(service, { memberId: person, access, scopes }, {
        memberId: agent, key: null, mode: person === agent ? 'self' : 'setup',
      });
    }
    // Upgrading an untouched assistant must leave its existing context intact.
    const unedited = await member('Existing', 'agent', owner);
    await db.query('UPDATE pm.team_members SET description=$1 WHERE id=$2', [legacyPurpose, unedited]);
    const prior = await pack(unedited, unedited, ['tasks.manage_assigned']);
    assert.equal(prior.profile, undefined);
    assert.equal(prior.member.description, legacyPurpose);

    // Older clients could save a tone or a note with no writing style.
    await db.query("INSERT INTO pm.assistant_preferences(agent_id,tone) VALUES ($1,'formal')", [unedited]);
    const formal = await pack(unedited, unedited, ['tasks.manage_assigned']);
    await db.query("UPDATE pm.assistant_preferences SET tone='warm',personality='Use examples.' WHERE agent_id=$1", [unedited]);
    const noted = await pack(unedited, unedited, ['tasks.manage_assigned']);
    const described = await member('Accountant', 'agent');
    await db.query('UPDATE pm.team_members SET description=$1 WHERE id=$2', [legacyPurpose, described]);
    const existingCompany = await pack(described, described, ['tasks.manage_assigned']);
    for (const context of [formal, noted, existingCompany]) {
      assert.equal(context.profile, undefined);
      assert.equal(context.member.description, legacyPurpose);
    }
    assert.equal(formal.works_for?.preferences?.tone, 'formal');
    assert.equal(noted.works_for?.preferences_say?.filter((line) => line.includes('Use examples.')).length, 1);

    // An appearance edit alone must leave the original voice in place.
    const self = await key(owner, ['tasks.manage_assigned']);
    const initial = await call(self, unedited);
    const renamed = await call(self, unedited, 200, { draft: { ...initial.draft, name: 'Sam' }, revision: initial.revision });
    const colored = await call(self, unedited, 200, { draft: { ...renamed.draft, color: 2 }, revision: renamed.revision });
    assert.equal(colored.draft.color, 2);
    const sameVoice = await pack(unedited, unedited, ['tasks.manage_assigned']);
    assert.equal(sameVoice.profile, undefined);
    assert.equal(sameVoice.works_for?.preferences?.tone, 'warm');
    assert.equal(sameVoice.works_for?.preferences?.personality, 'Use examples.');
    const beforeTitle = await call(manager, described);
    await call(manager, described, 200, { draft: { ...beforeTitle.draft, title: 'Finance' }, revision: beforeTitle.revision });
    assert.equal((await pack(described, described, ['tasks.manage_assigned'])).profile, undefined);
    const cleared = await call(self, unedited, 200, { draft: { ...colored.draft, purpose: '' }, revision: colored.revision });
    assert.equal(cleared.draft.purpose, '');
    const clearedPack = await pack(unedited, unedited, ['tasks.manage_assigned']);
    assert.ok(clearedPack.profile);
    assert.equal(clearedPack.member.description, null);
    assert.ok(!JSON.stringify(clearedPack.profile).includes(legacyPurpose));

    const own = await pack(personal, personal, ['tasks.manage_assigned']);
    assert.equal(own.member.description, null);
    assert.ok(!JSON.stringify(own.profile).includes(legacyPurpose));
    assert.deepEqual(own.profile?.says, profileLines(afterIdentity.draft, false));
    assert.ok(!JSON.stringify(own.profile).includes('A private example'), 'a task-only key never receives the private email writing sample');
    assert.deepEqual((await pack(owner, company, ['team.manage'])).profile?.says, profileLines(edited.draft));
    const hidden = await pack(me, company, ['tasks.manage_assigned']);
    assert.equal(hidden.profile, undefined);
    const stranger = await member('Colleague', 'member');
    const privatePack = await pack(stranger, personal, ['tasks.manage_assigned']);
    assert.equal(privatePack.profile, undefined);
    assert.equal(privatePack.works_for?.preferences, undefined);

    const picture = 'data:image/jpeg;base64,/9j/2Q==';
    const withPhoto = await call(mine, personal);
    const uploaded = await call(mine, personal, 200, { draft: withPhoto.draft, revision: withPhoto.revision, picture });
    assert.equal(photos.size, 1);
    const image = Array.from(photos)[0];
    assert.ok(uploaded.avatar_url?.endsWith(image));
    race = personal;
    await call(mine, personal, 409, { draft: uploaded.draft, revision: uploaded.revision, picture });
    assert.deepEqual(Array.from(photos), [image], 'a losing upload never replaces the first picture');
    race = '';
    const current = await call(mine, personal);
    const removed = await call(mine, personal, 200, { draft: current.draft, revision: current.revision, picture: null });
    assert.equal(photos.size, 0);
    assert.equal(removed.avatar_url, null);
    // The crop dialog keeps transparency for PNG files. Store the same bytes.
    const transparent = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=';
    const png = { draft: removed.draft, revision: removed.revision, picture: 'data:image/png;base64,' + transparent };
    await call(mine, personal, 422, { ...png, picture: 'data:image/jpeg;base64,' + transparent });
    const pngSaved = await call(mine, personal, 200, png);
    assert.equal(stored.toString('base64'), transparent);
    assert.ok(pngSaved.avatar_url?.endsWith('.png'));
    await call(mine, personal, 200, { draft: pngSaved.draft, revision: pngSaved.revision, picture: null });
    assert.equal(photos.size, 0);
    // A legacy client toggling Brief off should stop requesting short replies.
    const { updateMyAssistant } = await import('../src/lib/api/assistant');
    const personAccess = (await resolveMemberAccess(service, me))!;
    await updateMyAssistant(service, me, personAccess, { tone: 'warm' });
    const warm = (await call(mine, personal)).draft;
    assert.equal(warm.length, 'balanced');
    assert.equal(warm.example, draft.example);
    await updateMyAssistant(service, me, personAccess, { tone: 'brief' });
    assert.equal((await call(mine, personal)).draft.length, 'short');
    await db.query('SELECT pm.set_agent_delegate($2, $1)', [owner, personal]);
    await call(mine, personal, 403);
    assert.equal((await call(other, personal)).draft.example, '');
    console.log('Agent profile route, scope, privacy, handoff and conflict checks passed');
  } finally {
    await server.close();
    await db.close();
  }
}
verify().catch((error) => { console.error(error); process.exitCode = 1; });
