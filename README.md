# Workflow Deck

See what is running, what is scheduled next, and change it on the spot.

Workflow Deck is a local web dashboard for your **Claude Code agents** and your **Windows scheduled tasks**. Use it as a Claude Code plugin or on its own. No dependencies, no build step, no account, nothing leaves your machine.

![Workflow Deck showing demo data](docs/screenshot.png)

## Features

- **Agents board**: each Claude Code session and subagent is an animated card showing what it is doing, who asked for it, its model, tools, skills, MCP servers, tokens and time
- **Plan limits** at the top of every tab: how much is left of the Claude 5-hour and weekly windows, the ChatGPT one and the Gemini ones, with the time each renews. Read on this computer only (the `/usage` cache, the Habblaud statusline capture if you have it, Codex session files, and the local server of the Antigravity app while it is open, whose access code is sent only to 127.0.0.1), so the number is as recent as your last use. When Antigravity is closed the last Gemini numbers stay, dimmed
- **Run an agent** from the dashboard, strictly read-only, and read its answer there
- **Source tags** that separate your AI agents and scripts from installed programs and Windows tasks, with a filter for each
- **Live view** of running, scheduled, failed and disabled workflows, pushed to the browser as they change
- **24-hour timeline** of upcoming runs
- **Run, stop, enable and disable** from the list
- **Edit schedules** (daily, weekly, once, every N minutes) without opening Task Scheduler
- **Edit what a task runs**: program, arguments and start folder, with a confirmation and a backup
- **Open a terminal** in the folder of a task or agent, or continue a Claude conversation in it
- **Change the tools and skills** of an agent, from a searchable list with what each one does
- Search, status filters and folder filter
- Dark and light themes, English and Portuguese
- **Demo mode** with sample data, on any operating system

## Install in Claude Code

Requires [Node.js](https://nodejs.org) 20 or newer on your `PATH`. In Claude Code:

```text
/plugin marketplace add gbamnt/workflow-deck
/plugin install workflow-deck@workflow-deck
```

On Claude Code 2.1.275 or later this can be a single line: `/plugin install workflow-deck --marketplace gbamnt/workflow-deck`.

Then, in any project:

```text
/workflow-deck:open
```

Claude starts the dashboard and it opens in your browser. It stays up while that Claude Code session is open; running the command again reuses it. Options go after the command, for example `/workflow-deck:open --demo`.

## Run without Claude Code

There is nothing to install.

```bash
git clone https://github.com/gbamnt/workflow-deck
cd workflow-deck
npm start        # your real agents and scheduled tasks
npm run demo     # sample data
```

The dashboard opens at <http://127.0.0.1:4848>.

## Platforms

| | Windows | macOS and Linux |
|--|--|--|
| Agents board, editing tools and skills | Yes | Yes |
| Running a read-only agent | Yes | Not tested |
| Scheduled tasks | Yes | No (Windows Task Scheduler only) |
| Open a terminal | Yes | No |

If you keep Claude Code's files somewhere else, set `CLAUDE_CONFIG_DIR` and the dashboard reads from there.

## Options

| Option | Effect |
|--------|--------|
| `--demo` | Use sample data |
| `--port <n>` | Port to use (default 4848; the next free one is tried) |
| `--include-system` | Also list Microsoft system tasks, read-only |
| `--no-open` | Do not open the browser |

Pass options through npm with `--`, for example `npm start -- --port 5000`.

## Agents board

Open the **Agents** tab. It reads the files Claude Code already writes under `~/.claude`, so there is nothing to configure.

- **One region per project**, with a line taken from its README or CLAUDE.md, and whether it is working, waiting for you or stopped. A session started in a folder that gathers many projects is placed by the files it touched.
- **See everything, then zoom in.** Drag to move, scroll to zoom, click a project to frame it, press Esc to see all. From far away the cards keep only who and what.
- **Workers that look and move differently**, with a costume for their role and two ways of acting out each activity.
- Click a card up close for its tools, skills, MCP servers, tokens and history, and to change the `model` of an agent definition file (the original is kept as `.md.bak`).

Your scheduled AI agents and scripts sit on the same board, inside their project, with their schedule and last result. Click one to edit it.

It shows sessions active in the last four hours. Finished subagents are folded away until you ask for them.

### Agent terminal

**Open agent terminal** shows one agent from inside the dashboard: its task list, every step it takes (what it read, searched or ran, and whether it failed) and what it said, updating live. Tool output is never shown, and secrets in the text are masked.

The box at the bottom sends the agent a new command. It runs like any run started here, **read-only** (`Read`, `Grep`, `Glob`, US$ 1 cap). A session you opened elsewhere is never written to: the command goes to a copy of it (`--resume --fork-session`), and the terminal follows the copy. A session the dashboard started is continued in place. Either way the agent rereads the whole conversation, so a long one costs more of your plan. Subagents only take orders from the session that called them.

**Continue in PowerShell** is the old route: a real terminal window (Windows) running `claude --resume` with your normal permissions, for when the agent must change things.

### Tools and skills

For an agent that has a definition file, **Change tools and skills** writes the `tools` and `skills` fields of that file (the original is kept as `.md.bak`). It applies the next time the agent starts: a session already running cannot be changed from outside. A main Claude Code session has no such file. Skill descriptions are shown as their authors wrote them.

### Running an agent

**Run an agent** asks a command line you already use to investigate or review a project, with one of your agent definitions or a general assistant. You choose the provider, the model, which of the read-only tools it gets (Claude) and up to four skills, whose instructions are handed to it. Each run uses that provider's plan.

| Provider | Needs | Model list | Can it read outside the chosen folder? |
| --- | --- | --- | --- |
| Claude | Claude Code | Opus, Sonnet, Haiku, Fable | No |
| ChatGPT | Codex CLI or the ChatGPT/Codex desktop app, signed in | the ones your Codex lists | **Yes** |
| Gemini | Antigravity CLI (`agy`), signed in | the Google ones it lists | **Yes**, and it can use Google web search |

Read-only is enforced by each command line, not by the prompt:

- **Claude** gets only the `Read`, `Grep` and `Glob` tools, confined to the chosen folder, without MCP servers, skills or your settings hooks, with a US$ 1 budget cap.
- **ChatGPT** runs in Codex's read-only sandbox, which blocks writing and the network but **not reading anywhere your user can read**. Your Codex config and rules are not loaded.
- **Gemini** has no read-only mode, so the run is started with rules that deny writing files, editing files, running commands and MCP tools. On real runs, with those rules, neither the agent nor the subagents it started could change a file or run a program. It can still read anywhere your user can read and use Google web search. The request goes on the command line, which limits it to about 24 000 characters.
- At most 2 runs at once, each with a 10 minute limit. You can stop only the runs started from the dashboard.

Whatever an agent reads is sent to its provider, including secrets kept in those files. Pick the folder, and the provider, accordingly.

Sessions you started elsewhere can only be watched. Task descriptions and file names from your sessions appear on screen, so use `npm run demo` before sharing a screenshot.

## Workflows

The **Workflows** tab builds chains of agents. A workflow has a name, a project folder, up to 12 steps and up to 4 schedules.

- Each step is one of your agents (or the general assistant), with its own instruction, model, read-only tools and skills.
- For each step you tick which **earlier** steps hand it their answer. Those answers are attached to its instruction automatically, shared out so one long answer cannot crowd out the others. A step with nothing to wait for starts at once, so branches run side by side (2 runs at a time).
- If a step fails, the steps that depend on it are skipped and the independent branch still finishes.
- Schedules are daily, weekly, every N minutes or once. They fire **only while Workflow Deck is open**; a time missed while it was closed is skipped, never run late. The switch on the card turns the schedule off without deleting it.
- Each run keeps its history (last 40), the answer of every step, the estimated cost, and a Markdown report in `~/.workflow-deck/reports/<workflow>/` for runs nobody watched.

- Each step picks its **engine** (Claude, ChatGPT or Gemini) and one of that engine's models, so one workflow can mix them. Workflows saved before this keep running on Claude. A Gemini step receives at most 16 000 characters of earlier answers, because its command line refuses prompts above 24 000.
- The agent list of a step includes the agents of every folder above the project folder (for example a shared `.claude/agents` one level up), then your own.

Workflows live in `~/.workflow-deck/flows.json`. Steps are normal runs, so everything under "Running an agent" applies, including the read-only limits.

## Source tags

The source of each scheduled task is guessed from what it runs: a script of yours inside a project that uses AI is tagged as your AI agent; anything in an installation folder is tagged with the vendor name. If a guess is wrong, open the task and pick the right one. Your choices are saved in `~/.workflow-deck/origins.json`.

## Security model

This tool can start programs on your computer, so it is deliberately narrow:

- It listens on `127.0.0.1` only and rejects requests with a foreign `Host` or `Origin`.
- Every change requires a token generated at each start.
- A strict Content Security Policy is sent, and the UI never builds HTML from strings.
- Values reach PowerShell as JSON in an environment variable, never as part of a command line.
- Opening a terminal takes only an id: the server picks the folder, and the only thing it can launch there is an empty PowerShell or `claude --resume`.
- Editing a task's command changes what Windows will run. The previous one is saved in `~/.workflow-deck/backups`.
- Microsoft system tasks are hidden by default and always read-only.

It has **no user login**. Anyone or any program that can reach the port on your machine can use it. Do not expose it through a proxy or tunnel, and do not run it on a computer you share with people you do not trust.

## Limitations

- Scheduled tasks come from the Windows Task Scheduler only. The agents board follows Claude Code sessions, plus the ChatGPT runs started from the dashboard.
- You can edit time-based triggers. Sign-in, startup and event triggers are shown but not editable.
- Editing a daily or weekly trigger keeps its repetition and end date. Changing a trigger to a different type replaces it, and its extra options are lost.
- Some tasks can only be changed if you run Workflow Deck as administrator.

## Development

```bash
npm test
```

```
server/    HTTP server, live events, scheduler adapters and the agent reader
public/    Interface in plain HTML, CSS and JavaScript
test/      Tests with the built-in Node test runner
```

To support another scheduler, write an adapter with the same methods as `server/adapters/demo.js`: `list`, `run`, `stop`, `setEnabled`, `setTrigger` and `close`.

## License

[MIT](LICENSE)
