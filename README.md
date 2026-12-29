# Workflow Deck

See what is running, what is scheduled next, and change it on the spot.

Workflow Deck is a local web dashboard for your **Claude Code agents** and your **Windows scheduled tasks**. Use it as a Claude Code plugin or on its own. No dependencies, no build step, no account, nothing leaves your machine.

![Workflow Deck showing demo data](docs/screenshot.png)

## Features

- **Live team**: several agents from different AIs that write to each other, shown as connected boxes with a chat for each one
- **Projects**: group folders, and keep every chat and team of a project inside them
- **Open-source models** through Ollama or any OpenAI-compatible server
- **Main chat** at the top of the **Now** tab: talk to Claude, Gemini or Codex in one place, pick the project folder from a built-in folder browser (recents, search, drives, navigate or paste), switch between 3 visible AI buttons, choose a **Team** or assistant from a searchable card picker, and keep your chat history saved locally. All three AIs can optionally edit files inside a project folder with no code to type, automatic backups and one-click undo (Claude via its restricted edit hook; Gemini and Codex stay read-only while the server validates and writes token-marked file blocks)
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

## Main chat

The **Chat** tab opens with a top bar showing the active project folder, team/assistant, and 3 visible AI buttons (**Claude**, **Gemini**, **Codex** — with the reason shown when one is not installed).

- Click the folder button to open the folder picker: recent and known folders at the top, search, browse drives and subfolders (only folder names are listed, local `127.0.0.1` only, token-protected, hidden/system folders and UNC links ignored, fake tree in `--demo`), or paste a path. The same folder picker is available in **Ask for help** and **Routines**.
- Click the team/assistant button to pick a **Team** (showing name, description and member count) or an individual assistant from searchable cards.
- Press **Enter** to send (**Shift+Enter** for a new line) and **Stop** to interrupt a reply or orchestrated team turn in progress.
- Previous conversations are listed on the left with **New chat** and delete. They are stored in `~/.workflow-deck/chats/` (in memory only under `--demo`).
- Follow-up messages continue the same conversation (`--resume` for Claude, `codex exec resume` for Codex, `--conversation` for Gemini with recent-history fallback when no id is returned).
- Responses are rendered safely with DOM nodes (never `innerHTML`), and only `http://` and `https://` links are clickable.

### Edit mode (Claude, Gemini and Codex)

Routines and **Ask for help** always stay **read-only**. In Chat, each conversation has a **Can edit files** switch that starts **off**:

1. No code is asked. Turning on **Can edit files** works at once: the server accepts changes only from the dashboard's own page (see "Security model").
2. Unsafe folders are refused for editing: drive roots, your home folder, any folder containing `~/.claude` or `~/.workflow-deck`, and the Workflow Deck project itself. A folder that only contains the project is accepted, and no file of the project can be written.
3. **Claude**: when edit mode is on, Claude runs with `--restricted --tools Read,Grep,Glob,Edit,Write --permission-mode acceptEdits --permission-prompts none --strict-mcp-config --disable-slash-commands`, confined to the conversation folder. Before every `Edit` or `Write`, a `PreToolUse` hook (`server/chat/backup-hook.js` + `server/chat/backup.js`) resolves the real path (including `..` and symlinks), blocks anything outside the project folder or inside `.git`, `.claude`, `.gemini`, `.agents`, `.agent`, `.vscode`, `node_modules`, or files named `.env*`, `.mcp.json`, `CLAUDE.md`, `AGENTS.md`, and saves a backup in `~/.workflow-deck/undo/<chat>/<turn>/`.
4. **Gemini and Codex**: neither CLI is ever given write permissions; both keep their existing read-only locks. When edit mode is on, the prompt asks for complete file blocks marked with a random per-turn identifier. On the final answer of that turn, the server (`server/chat/file-blocks.js`) parses and validates every block atomically using the same `server/chat/paths.js` rules and `server/chat/backup.js` manifest as Claude. Forged blocks without the round's identifier are ignored; any incomplete, oversized, binary, or refused-path block cancels all writes for that round and displays the reason. Files are never deleted.
5. After each reply, the changed files are listed with an **Undo** button that restores backups and deletes files created in that turn. If a file changed again after the reply, Workflow Deck warns you and asks for confirmation before overwriting it.

## Where things are

A side menu: **Start** (every project with its teams; "Open team" shows the live team screen, "Back" returns), **Chat** (one assistant), **Activity** (what is running now), **Assistants** (the job sheets) and **Automations** (sequences and scheduled tasks). Older section names below (Live team, Companies, Now, Team, Workflows) refer to these screens. Keys 1 to 5 jump between them.

## Live team

Create a team of up to 8 agents and give each one a name, an AI (Claude, ChatGPT/Codex, Gemini or an open model), a model and a role. Write to any of them; they write to each other, and answers go back to whoever asked. The map shows who is talking to whom. There is a limit of turns per request and a **Stop** button, and every turn uses the plan of that agent's AI. Team agents are **read-only**.

## What team agents can do

Each team has two switches. **Files:** the agent's reply carries the file, and the server checks the path, saves a copy and writes it inside the team folder, with Undo. **Commands:** inside the team folder they run on their own, in a bubblewrap sandbox (WSL Ubuntu on Windows) that sees only that folder, with no internet; the folder is copied first so it can be put back. For anything outside, the agent asks and you choose **Allow once** or **Always allow**; what runs there has your own rights and cannot be undone. Needs `bwrap` installed in WSL.

## Projects

**Projects** (top bar) takes a name and up to 8 folders. With a project selected, the chat and the live team show only its conversations, and new ones work only in its folders; the server enforces it. Claude is confined to those folders. Codex and Gemini cannot write outside them, but their command lines can still **read** other files on your computer.

## Open-source models

Start [Ollama](https://ollama.com) (or an OpenAI-compatible gateway) and its models appear under **Open source**. They can list and read files of the chosen folders; files such as `.env` are refused. By default the deck looks at `http://127.0.0.1:11434/v1` and `http://127.0.0.1:20128/v1`; change them with `WD_OLLAMA_URL`, `WD_OPENAI_URL` and `WD_OPENAI_KEY`. If you point them to a server that is not on your computer, what the agent reads is sent there.

## Signing in

The settings menu has **Sign in** for Claude, ChatGPT (Codex) and Gemini. It opens the program's own sign-in in a terminal (Windows). Workflow Deck never sees your password or token.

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

## Team

The **Team** tab shows your agent definitions as cards of chiefs and specialists, and lets you both **run** and **edit** teams.

### Running a team (Claude, Gemini and Codex)

- Click **Chat with team** on any team card (or pick a team from the Chat team/assistant card picker) to talk to the whole team.
- **Claude**: the chief runs with `--restricted` and receives the team members as subagents via `--agents` (each with its own description, instructions and model) using `--output-format stream-json --verbose`, so called members, final answer, cost and session id are all captured. Only the chief gets the `Agent` tool; members receive at most the conversation's tools (`Read`, `Grep`, `Glob`, plus `Edit`, `Write` only when edit mode is on) — never `Agent`, `Bash`, `PowerShell` or `WebFetch`. Uses a US$ 5 cap per turn.
- **Gemini and Codex**: because neither has native subagents, the server (`server/chat/team-orchestrator.js`) runs the chief to plan up to 4 member tasks, runs each chosen member one at a time under the normal read-only locks while showing who is working right now, and lets the chief combine the results into the final answer. Clicking **Stop** aborts the active step and cancels the rest of the round.

### Editing teams

- Create a team (prefix, chief and members), add or edit a member (description, instructions, model), change a team's chief, remove a member, or remove a whole team.
- Every write to real `.claude/agents/*.md` files requires the session token and must come from the dashboard's own page.
- Before editing, Workflow Deck copies the original file to `~/.workflow-deck/agent-backups/`. Removing a member or team moves its files there (never permanently deletes them), and **Undo** restores the last change.
- Names are strictly validated (`^[a-z0-9][a-z0-9-]{0,63}$`, no Windows reserved names), creating never overwrites existing files, symlinks leaving the agents folder are refused, single-line frontmatter values cannot contain line breaks, unknown frontmatter fields and `tools` are preserved when editing, new agents start with `tools: Read, Grep, Glob`, plugin agents are read-only, and `--demo` writes nothing to disk.
- Reporting overrides (`Reports to` and chief selection) are stored in `~/.workflow-deck/team.json`.

## Source tags

The source of each scheduled task is guessed from what it runs: a script of yours whose name or content calls a model is tagged as your AI agent, and any other script is shown as a plain script (no character, a gear and a "no AI" badge); anything in an installation folder is tagged with the vendor name. If a guess is wrong, open the task and pick the right one. Your choices are saved in `~/.workflow-deck/origins.json`.

## Security model

This tool can start programs on your computer, so it is deliberately narrow:

- It listens on `127.0.0.1` only and rejects requests with a foreign `Host`, `Origin` or `Sec-Fetch-Site`. A change is accepted only when the browser says it came from the dashboard's own page.
- Every change requires a token generated at each start.
- A strict Content Security Policy is sent, and the UI never builds HTML from strings.
- Values reach PowerShell as JSON in an environment variable, never as part of a command line.
- Opening a terminal takes only an id: the server picks the folder, and the only things it can launch are an empty PowerShell, `claude --resume` or the sign-in of one of the three AIs.
- Editing a task's command changes what Windows will run. The previous one is saved in `~/.workflow-deck/backups`.
- Microsoft system tasks are hidden by default and always read-only.

It has **no user login** and no unlock code. Those checks stop other web pages, not other programs: any program on your machine that can reach the port can use everything here, including turning on file editing. Do not expose it through a proxy or tunnel, and do not run it on a computer you share with people you do not trust.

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

## Companies and characters

**Companies** shows each project as a company with its teams and agents. Click an agent to change its skin, hair, outfit and accessory; the look is saved in `~/.workflow-deck/looks.json`. Each live-team agent can also have up to 4 skills.
