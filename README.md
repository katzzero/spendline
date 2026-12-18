# SpendLine

Token spend and prompt-cache guard for OpenCode.

**SpendLine is not a curiosity dashboard - it is a saving instrument.** Every
number it shows answers one actionable question: *am I about to waste tokens?*

## Principles

1. **Alert only when action is possible.** Low cache hit on a free local model
   is not worth showing. Low hit on a paid cloud provider with a large context
   is, together with the exact suggestion (`/compact`, new session, freeze
   AGENTS.md edits).
2. **Never spend tokens to save tokens.** Everything is local counting of
   server events. No extra model calls, ever.
3. **Cheap by default.** Opt-in auto-compact, small daily aggregates in
   storage, no prompt content is ever persisted.

## What it shows

- Per-session rolling **cache hit rate** (formula:
  `cacheRead / (cacheRead + cacheWrite + inputRaw)`) and average context.
- **Per-day / per-provider** aggregates: new tokens (input + output +
  reasoning), cache read, hit %, cost.
- **OpenCode Go daily budget** (default 25M new tokens/day) shown as a line in
  the dialog and the report.
- **Go quota state**: when the provider rejects a call with 429, the window
  (5h/weekly/monthly), reset time and message are kept and shown, persisted
  across restarts and marked stale once the reset time passes.
- **Free models available now** (cost zero on every tier), so work can be
  routed there instead of spending.
- Status levels per session (🟢 ok / 🟠 warn / 🔴 floor / ⚪ idle) rendered in
  the dialog and the report - nothing is injected into the session.
- **Auto-compact** toggle in the dialog (default OFF): when on, a session is
  compacted once it has 3+ calls in the window and either the rolling hit drops
  below `compactHit` (presets 5/10/15/20/25%, default 10%) or the average
  context exceeds `compactCtx` (default: 0 = off), with a 10 min cooldown per
  session.

## Layout

```
src/index.ts     server part: event aggregation, status levels, auto-compact,
                 RPC (config + toggle), spend_stats tool
src/rpc.ts       typed RPC contract (getConfig / setAutoCompact / configChanged)
gui/plugin.toml  Desktop GUI manifest
gui/init.js      window half: SpendLine button (composer pill + /spendline)
                 opening a dialog with config and the auto-compact toggle (RPC)
docs/openapi.json  contract snapshot fetched from the running server (v2.5.1)
```

## Install (global)

Add the plugin to `~/.config/opencode/opencode.json` (back up the folder first):

```jsonc
{
  "plugins": [
    { "package": "/absolute/path/to/spendline", "options": { "dailyBudgetGo": 25000000 } }
  ]
}
```

## Test without the GUI

The dialog is only a view; the logic is in the server part and is testable
from the terminal:

1. **spend_stats matches the database.** Make a couple of calls, run
   `spend_stats` in a session, then compare with the latest assistant message
   stored by opencode in its data directory
   (`sqlite3 ~/.local/share/opencode/opencode.db "select data from session_message where type='assistant' order by seq desc limit 1;"`).
   Token numbers must match exactly.
2. **Status levels.** Load with options `{"warn": 0.99}` and check that the
   session rows switch to 🟠 after a few calls (and 🔴 with `{"floor": 0.99}`).
3. **Budget line.** Set `dailyBudgetGo` to a tiny value (e.g. 1000) and confirm
   the `go budget today` line shows >100% on the next Go call.
4. **Auto-compact RPC.** Call it over HTTP (the body is wrapped in `input`):
   `opencode api post /api/rpc/spendline/getConfig --data '{"input":{}}'`
   and `... setAutoCompact --data '{"input":{"enabled":true}}'`.
5. **Local models.** Run the same flow against a local ollama provider; the
   status stays ⚪ idle (only cloud providers are graded).
6. **GUI last.** `opencode-desktop --plugin-dir <folder>` loads it for one
   launch; `opencode-desktop --plugin-index` lists what it contributed.

## Roadmap

- [x] server part: event aggregation, status levels, Go budget line, free
      models, `spend_stats` tool
- [x] persist daily aggregates in `ctx.storage`
- [x] GUI button (composer pill + `/spendline`) opening a dialog with config
      and the auto-compact toggle (RPC)
- [x] opt-in auto-compact below the floor
- [x] Go quota capture: window, reset time and message from 429 responses
      (`x-ratelimit-*` headers are parsed too when a build sends them)
- [ ] sub-agent rollup into the root session
- [ ] TUI status line

## License

MIT. See `NOTICE` for the projects whose ideas and formulas inspired this.
