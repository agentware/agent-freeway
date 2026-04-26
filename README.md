# agent-freeway

[![npm version](https://img.shields.io/npm/v/agent-freeway)](https://www.npmjs.com/package/agent-freeway)

**A gateway between your local Claude Code or Codex and any mobile or web app.**

You keep running the coding agent on your own machine. `agent-freeway` is the
line between that agent and a chat app you already use — Telegram, or the
[ticlawk](https://ticlawk.com) mobile app. You send a message in the chat app,
your local agent replies there.

```text
Claude Code / Codex / OpenClaw   <->   agent-freeway   <->   Telegram / ticlawk / web apps
```

Left side: your local agent runtime.
Middle: `agent-freeway`, running on your machine.
Right side: the mobile or web client people actually talk through.

---

## Quickstart — Telegram in 5 minutes

This is the fastest way to see it work. You need a Telegram bot token from
[@BotFather](https://t.me/BotFather) and a project directory on this machine
where Claude Code can run.

```bash
# 1. install
curl -fsSL https://raw.githubusercontent.com/agentware/agent-freeway/main/install.sh | bash

# 2. choose Telegram as the active adapter
agent-freeway config set adapter telegram

# 3. store Telegram auth locally
agent-freeway auth telegram --bot-token <your-bot-token>

# 4. restart the daemon so it starts polling the bot
# Linux
systemctl --user restart agent-freeway

# macOS
launchctl kickstart -k gui/$(id -u)/agent-freeway

# 5. connect that bot to a Claude Code project
agent-freeway connect --adapter telegram --workdir /path/to/project

# optional: if you want to resume an existing Claude Code session instead,
# add --session-id <claude-session-id>

# 6. say hi to your bot on Telegram — the first DM becomes the bot's only chat
```

`--workdir` is the important part. `agent-freeway` binds the adapter to a local
project directory and runtime. `--session-id` is optional: use it only when you
want to resume an existing Claude Code or Codex conversation instead of letting
the next message create a fresh session automatically.

**Finding `<claude-session-id>`** — if you want to resume, use the filename
(without `.jsonl`) of the transcript under `~/.claude/projects/**/`. Pick the
one whose working directory matches the project you want the bot to work on.

If `hello` in Telegram comes back as a reply from that Claude Code session,
you're done. Everything below is for when you want ticlawk, Codex, OpenClaw,
or more control.

---

## Using ticlawk instead of Telegram

If you want the [ticlawk mobile app](https://ticlawk.com) instead, the flow is
slightly different — ticlawk hands you a 6-digit code in the app:

```bash
agent-freeway config set adapter ticlawk

# Linux
systemctl --user restart agent-freeway

# macOS
launchctl kickstart -k gui/$(id -u)/agent-freeway

agent-freeway auth ticlawk --code <6-digit-code>
agent-freeway connect --adapter ticlawk --workdir /path/to/project
```

Full walkthrough: [docs/clients/ticlawk.md](docs/clients/ticlawk.md).
Telegram details: [docs/clients/telegram.md](docs/clients/telegram.md).

---

## Using Codex or OpenClaw instead of Claude Code

Keep the same two-step adapter flow:

1. `agent-freeway auth <adapter> ...`
2. `agent-freeway connect --adapter <adapter> ...`

Then swap the runtime locator with `--type`:

```bash
# Telegram + Codex
agent-freeway connect --adapter telegram --type codex --workdir /path/to/project

# ticlawk + Codex
agent-freeway connect --adapter ticlawk --type codex --workdir /path/to/project

# Telegram + OpenClaw
agent-freeway connect --adapter telegram --type openclaw --agent-id main

# ticlawk + OpenClaw
agent-freeway connect --adapter ticlawk --type openclaw --agent-id main
```

Runtime locators at a glance:

| Runtime     | Required       | Optional resume handle | Where to find it                                              |
|-------------|----------------|------------------------|---------------------------------------------------------------|
| Claude Code | `--workdir`    | `--session-id`         | filename of `~/.claude/projects/**/*.jsonl` (without `.jsonl`)|
| Codex       | `--workdir`    | `--session-id`         | `payload.id` in the first `session_meta` record of `~/.codex/sessions/**/*.jsonl` |
| OpenClaw    | `--agent-id`   | none                   | logical agent name (`main` by default)                        |

[OpenClaw](https://github.com/openclaw/openclaw) is an open-source local-first
agent runtime; skip this row if you don't use it.

OpenClaw has built-in channels; use `agent-freeway` only if you want a single
chat surface across Claude Code, Codex, and OpenClaw.

---

## `auth` vs `connect`

You only need to know this once:

- **`auth`** — store adapter-specific setup input locally.
  Telegram takes `--bot-token`. ticlawk takes `--code`.
- **`connect`** — connect the selected adapter to a local runtime.
  Use `--workdir` for Claude Code / Codex, optionally add `--session-id` to resume,
  or use `--agent-id` for OpenClaw.

`auth` is adapter-specific by subcommand shape:
- `agent-freeway auth telegram --bot-token ...`
- `agent-freeway auth ticlawk --code ...`

That keeps adapter auth flags scoped to the adapter without making users learn
the `--` passthrough convention.

---

## Daily use

After setup, the usual workflow is simple:

- Keep `agent-freeway` running as a user service. If you installed with the
  default installer, it restarts on login and after crashes.
- Keep using the same Telegram chat or ticlawk channel. The adapter auth and
  channel binding stay on disk until you change them.
- If you want the same agent to work on a different project, run
  `agent-freeway connect ...` again with the new `--workdir`.
- If you want to resume an existing Claude Code or Codex conversation, add
  `--session-id`; otherwise the next message creates a fresh session.
- If an OpenClaw agent changes, reconnect with the new `--agent-id`.
- If replies stop because the local runtime session ended, run `connect` again
  or reset the session from the client UI.
- `agent-freeway health` is the first thing to check when something feels off.

---

## Verifying and troubleshooting

```bash
agent-freeway health
```

- `ok: true` and the adapter-specific fields populated → you're good.
- Can't reach `127.0.0.1:8741` → the daemon isn't running. Start it with
  `systemctl --user restart agent-freeway`,
  `launchctl kickstart -k gui/$(id -u)/agent-freeway`, or `agent-freeway start`.
- Telegram shows `runtimeConnected: true` and `connectedChat: false` →
  send the first DM to the bot to claim its only chat.
- Telegram shows `botConfigured: false` → rerun
  `agent-freeway auth telegram --bot-token ...`, then restart the daemon.
- ticlawk shows `apiKey: false` → rerun
  `agent-freeway auth ticlawk --code ...`, then
  `agent-freeway connect --adapter ticlawk ...`.

Logs:

```bash
tail -f ~/.agent-freeway/agent-freeway.log         # normal output
tail -f ~/.agent-freeway/agent-freeway-crash.log   # crashes, signals, exit diagnostics
```

---

## What the installer does

```bash
curl -fsSL https://raw.githubusercontent.com/agentware/agent-freeway/main/install.sh | bash
```

It expects local `node` and `npm`, then:

- installs the npm package under `~/.local/share/agent-freeway`
- writes the `agent-freeway` wrapper to `~/.local/bin/agent-freeway`
- creates `~/.agent-freeway/` for config and logs
- installs a user-level service — systemd on Linux, launchd on macOS — so the
  daemon restarts on login and on crash

Prefer not to `curl | bash`? Manual install:

```bash
npm install --prefix ~/.local/share/agent-freeway --no-save agent-freeway
mkdir -p ~/.local/bin
cat > ~/.local/bin/agent-freeway <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
exec node "${XDG_DATA_HOME:-$HOME/.local/share}/agent-freeway/node_modules/agent-freeway/bin/agent-freeway.mjs" "$@"
EOF
chmod +x ~/.local/bin/agent-freeway
```

That manual path installs the CLI only. It does **not** create a background
service for you.

If you want to test manually after that, run:

```bash
agent-freeway start
```

If you want the same long-running setup as the installer, you need a user-level
service that runs `agent-freeway start`:

- Linux: create `~/.config/systemd/user/agent-freeway.service`, then run
  `systemctl --user daemon-reload` and `systemctl --user enable --now agent-freeway`
- macOS: create `~/Library/LaunchAgents/agent-freeway.plist`, then run
  `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/agent-freeway.plist`

Update with `agent-freeway update`. To uninstall, remove:

- `~/.local/share/agent-freeway`
- `~/.local/bin/agent-freeway`
- `~/.agent-freeway`
- `~/.config/systemd/user/agent-freeway.service` (Linux)
- `~/Library/LaunchAgents/agent-freeway.plist` (macOS)

---

## Config

Config lives in `~/.agent-freeway/.config`. Most people only need to set
`adapter`, then use `auth` for adapter-specific setup. The dotted
credential keys below still exist for manual or advanced setups.

```bash
agent-freeway config                              # show current config
agent-freeway config set adapter telegram         # or: ticlawk
agent-freeway auth telegram --bot-token <t>
agent-freeway auth ticlawk --code <6-digit-code>
agent-freeway config set telegram.bot-token <t>   # advanced/manual override
agent-freeway config set ticlawk.connector-api-key <k> # advanced/manual override
agent-freeway config set streaming off            # disable streaming output globally
agent-freeway config set streaming.codex default  # per-runtime override
```

Key mapping (for anyone editing the file directly):

| Config key            | Env var              |
|-----------------------|----------------------|
| `adapter`             | `AF_ADAPTER`         |
| `telegram.bot-token`  | `TELEGRAM_BOT_TOKEN` |
| `ticlawk.connector-api-key` | `TICLAWK_CONNECTOR_API_KEY` |
| `ticlawk.api-url`     | `TICLAWK_API_URL`    |

Streaming defaults to on. Full CLI reference: `agent-freeway help`.

---

## CLI reference

<!-- usage:start -->
```text
agent-freeway

Usage:
  agent-freeway help
  agent-freeway help <command>
  agent-freeway start
  agent-freeway health
  agent-freeway config
  agent-freeway config get <adapter|streaming...|telegram.bot-token|ticlawk.connector-api-key|ticlawk.api-url>
  agent-freeway config set <adapter|streaming...|telegram.bot-token|ticlawk.connector-api-key|ticlawk.api-url> <value>
  agent-freeway auth <adapter> [adapter-auth-args...]
  agent-freeway connect [--adapter <adapter>] [--session-id <id>] --workdir <dir>
  agent-freeway connect [--adapter <adapter>] --type codex [--session-id <id>] --workdir <dir> [--name <name>]
  agent-freeway connect [--adapter <adapter>] --type openclaw --agent-id <id> [--name <name>]
  agent-freeway update [-y]
  agent-freeway version

Commands:
  auth     store adapter-specific auth/setup input locally
  connect  connect the selected adapter to a local runtime

Config examples:
  agent-freeway config get adapter
  agent-freeway config set adapter telegram
  agent-freeway config set adapter ticlawk
  agent-freeway config set streaming off
  agent-freeway config set streaming.codex default
  agent-freeway config set telegram.bot-token <bot-token>   # advanced/manual
  agent-freeway config set ticlawk.connector-api-key <key>   # advanced/manual
  agent-freeway config set ticlawk.api-url <api-url>        # advanced/manual

Examples:
  agent-freeway auth telegram --bot-token <bot-token>
  agent-freeway auth ticlawk --code <6-digit-code>
  agent-freeway connect --adapter telegram --workdir /path/to/project
  agent-freeway connect --adapter telegram --session-id <claude-session-id>
  agent-freeway connect --adapter ticlawk --type codex --workdir /path/to/project
```
<!-- usage:end -->

---

## How it works

1. You send a message in Telegram or ticlawk.
2. The adapter delivers it to the local `agent-freeway` daemon.
3. The daemon routes it into the bound Claude Code / Codex / OpenClaw session
   on your machine.
4. The runtime replies; `agent-freeway` captures the output (including
   streaming tokens and supported artifacts).
5. The reply goes back through the adapter to the same chat.

The daemon owns the binding — which adapter target talks to which local
runtime, and the metadata needed to resume that runtime later. Adapters own
their own authentication. That's the whole architecture.
