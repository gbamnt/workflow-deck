---
description: Open the Workflow Deck dashboard (your Claude Code agents and scheduled tasks) in the browser
argument-hint: "[--demo] [--port <n>] [--include-system] [--no-open]"
---

Start the Workflow Deck dashboard for the user.

Run this command **in the background**, so it keeps serving while the session goes on:

```bash
node "${CLAUDE_PLUGIN_ROOT}/server/index.js" $ARGUMENTS
```

Pass on only the options listed in the hint above. There is nothing to install first; it needs Node.js 20 or newer.

Then read the command's output once and tell the user, in their language:

- the address it printed (normally http://127.0.0.1:4848);
- if it says it was already running, that the existing dashboard was opened instead;
- otherwise, that it stays up while this Claude Code session is open.

If `node` is not found or the version is too old, say so and point to https://nodejs.org. Do not change the dashboard's files.
