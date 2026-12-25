# How to structure your agent team

The simplest team that works, for a company of any size. Start here, then grow it one agent at a time.

## The shape

1. **One personal assistant per person.** Each person gets their own assistant. It works only for them, within what they can see: their tasks, reminders and inbox, from their own chat. An Owner can choose who gets a personal assistant in **AI Agents > Setup**.
2. **One company orchestrator.** Work for the company reaches the orchestrator first. It hands each piece to the right agent on its team, settles their blockers and questions itself, and keeps the parent task up to date. Create it from the **Orchestrator** template.
3. **Specialists under the orchestrator.** A builder, a reviewer, a triage agent, a reporter: each works for the orchestrator (Access > Works for). Add a second orchestrator under the first only when one team grows too big to route well, up to four levels.
4. **People only for real decisions.** Agents ask their orchestrator first. The orchestrator brings a person only what only a person can decide (money, a client, anything that cannot be undone), as one short question with choices. People can answer in My Tasks.

```
You and your team
  each person ── their personal assistant

The company
  Orchestrator
    ├── Builder
    ├── Reviewer
    └── Inbox triage
```

## The rules the app keeps

- **No skipping levels.** An agent hands work only to the agents directly under it. To reach an agent further down, work goes through the agent above it (`403 not_your_report` otherwise).
- **Who can use an agent narrows down the chart.** A person may use an agent only if they are in its own "Who can use it" and in every orchestrator's above it. Its page, under **Connections**, shows the limit it inherits in plain words.
- **Only through its orchestrator.** Turn it on for a specialist and people reach it only by asking its orchestrator.
- **Ask first.** Turn it on and the agent's managers approve once before it takes work from someone who does not manage it.
- **Acting for the person who asked.** A company agent works for the person behind each request, within what that person may do, at every hop of the chain.

## Permissions by connection

The **Advanced** tab shows each company agent's connections. Edit the named key using its own permissions. Other keys keep their scopes. Removing a permission from its last key also removes a grant made through a key. Permissions assigned separately in Team stay in place.

`GET /api/v1/agents/{id}/powers` summarizes live keys and direct permissions. Use `PUT` only when `can_edit` is true and the summary matches a single key. For multiple keys or separate permissions, use `PATCH /api/v1/api-keys/{id}` with the selected key's scopes. If a new grant would enable a permission on another key, PM stops the edit. An Owner can review that member's permissions in Team.

If a manual key expires or is revoked before the move, create one scoped key in the app before turning hosting on. See [company connection recovery](runtime.md#2-collect-keys).

A company agent acting for a person keeps its own tools. It cannot use personal-only tools through a temporary delegation. The person's own assistant follows [personal settings and permissions](assistant-actions.md).

## Setting it up

- In **AI Agents > Agents**, select **New**. Choose a template, name the agent, set who it works for and who can use it, then choose projects and access. Review the settings and select **Create agent**. The wizard suggests an orchestrator when you add a second company agent and neither has one yet.
- **From a chat**: an Owner's own AI tool can do the same. See [Set up from a chat](setup-by-ai.md): create the orchestrator first (`hire_agent` with `template_key: "orchestrator"`), then each specialist, then set `orchestrator_id` with `set_agent_access`.
