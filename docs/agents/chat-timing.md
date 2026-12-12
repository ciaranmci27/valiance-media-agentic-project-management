# Measuring chat speed

## From Send to visible text

In Ask or AI Chats, send a message and keep the conversation visible. In the browser console, read the local User Timing entries.

```js
performance.getEntriesByName('pm:chat:send-to-answer', 'measure').map(({ duration, detail }) => ({
  acknowledgementMs: Math.round(detail.ackMs),
  visibleTextMs: Math.round(duration),
}))
```

Both numbers start when the browser queues the message. Acknowledgement ends when the outbox receives the saved request. Visible text ends at the first observed viewport intersection of a rendered answer, streamed or saved. This approximates paint. It excludes thinking indicators, tool status and empty updates. The saved copy of a streamed answer counts only once. A retry starts a new clock.

These samples stay in the tab. They contain no text or identifiers. The browser clears the batch when it reaches 64 entries and another arrives. Pending samples are discarded when the tab is hidden. A reply without an acknowledgement in this tab or a visible answer may have no sample.

## Inside the runtime

Run [the read-only turn report](../../scripts/report-turn-times.ts) with a read-only database connection in `REPORT_DATABASE_URL`. Pass the agent ID, a deployment time in UTC and the number of days on either side.

```sh
npx tsx --tsconfig tsconfig.mcp-test.json scripts/report-turn-times.ts <agent-id> <switch-time> 7
```

Compare the same agent, provider and type of work across periods. The report groups replies by tool steps and shows the median, 95th percentile and sample count for each observed span. Missing spans stay missing. The last attempt supplies timings for a retried turn. These measurements travel with the existing `usage.recorded` event, so turns without a usage event have no runtime timing.

| Field | Interval |
| --- | --- |
| `queue_ms` | From wake to starting the claim, including any recovery lookup and worker wait |
| `claim_ms` | Starting the claim to receiving it |
| `prepare_ms` | Receiving the claim to starting the turn, including history and voice work |
| `runner_ms` | Starting the turn to the runner returning |
| `delivery_ms` | Runner return through closing progress, finishing and releasing the claim |

Three measurements overlap with `runner_ms`. The parent records `process_ready_ms` through handing the turn to the child. The child records `agent_setup_ms` through starting the Hermes conversation, including tool discovery. Its `first_text_ms` runs from the same child start through the first streamed text and includes setup. Hermes can do additional work before the provider call. Avoid adding these overlapping measurements to the parent times or subtracting timestamps across machines.
