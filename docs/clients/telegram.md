# Telegram

## Configure the Adapter

1. Configure the adapter on the host:

```bash
agent-freeway config set adapter telegram
```

2. Store the bot token locally:

```bash
agent-freeway auth telegram --bot-token YOUR_BOT_TOKEN
```

3. Start `agent-freeway`.

If the daemon is installed as a user service, restart it after changing the
token or adapter:

Linux:

```bash
systemctl --user restart agent-freeway
```

macOS:

```bash
launchctl kickstart -k gui/$(id -u)/agent-freeway
```

You can verify the bot is live with:

```bash
agent-freeway health
```

When the bot is connected, `health` reports `botConfigured`, `botId`, and
`botUsername`.

## Choose a Workdir, Then Optionally Resume a Session

For Claude Code and Codex, the required input is the local project directory:

- `--workdir /path/to/project`

`--session-id` is optional. Use it only when you want Telegram to continue an
already-running local conversation instead of creating a fresh session on the
next message.

How to find an existing `sessionId` if you want to resume:

Claude Code:

- `agent-freeway` looks for local transcripts in `~/.claude/projects/**/*.jsonl`
- the `sessionId` is the transcript filename without `.jsonl`

Codex:

- `agent-freeway` looks for local sessions in `~/.codex/sessions/**/*.jsonl`
- the `sessionId` is the `payload.id` from the first `session_meta` line
- if you have multiple Codex sessions, match the file by `payload.cwd`

OpenClaw:

- use the logical OpenClaw agent name you want this bot to talk to
- `main` is the usual default
- if you already have a session key like `agent:research:main`, connect with `--agent-id research`

## Connect a Runtime on the Host

Run `agent-freeway connect ...` on the same machine where Claude Code, Codex, or
OpenClaw is running.

Claude Code:

```bash
agent-freeway connect --adapter telegram --workdir /path/to/project

# optional: resume an existing session
agent-freeway connect --adapter telegram --workdir /path/to/project --session-id YOUR_SESSION_ID
```

Codex:

```bash
agent-freeway connect --adapter telegram --type codex --workdir /path/to/project

# optional: resume an existing session
agent-freeway connect --adapter telegram --type codex --workdir /path/to/project --session-id YOUR_SESSION_ID
```

OpenClaw:

```bash
agent-freeway connect --adapter telegram --type openclaw --agent-id YOUR_AGENT_ID
```

## How the Flow Works

1. `auth` stores the Telegram bot token locally.
2. Restart the daemon so the bot starts polling.
3. `connect --adapter telegram ...` registers the target runtime locally.
4. The first private DM to the bot becomes its only connected chat.
5. Later messages in the same DM route directly to the connected runtime.

## End-to-End Flow

1. `agent-freeway config set adapter telegram`
2. `agent-freeway auth telegram --bot-token ...`
3. `systemctl --user restart agent-freeway` or `launchctl kickstart -k gui/$(id -u)/agent-freeway`
4. Decide which local project directory this bot should work in
5. `agent-freeway connect --adapter telegram --workdir ...`
6. Optionally add `--session-id ...` if you want to resume an existing session
7. Send the first private message to the bot
8. That DM becomes the permanent chat for that runtime

## What You Should See Next

1. Run:

```bash
agent-freeway connect --adapter telegram --workdir /path/to/project
```

2. Send `hello` to the bot in a private DM.
3. The bot should reply from the connected runtime in that same DM.
4. `agent-freeway health` should show `runtimeConnected: true` and `connectedChat: true`.

## Troubleshooting

Start with:

```bash
agent-freeway health
```

Expected shape:

```json
{
  "ok": true,
  "adapter": "telegram",
  "botConfigured": true,
  "botId": 123456789,
  "botUsername": "your_bot",
  "runtimeConnected": true,
  "connectedChat": true
}
```

If `runtimeConnected` is `true` but `connectedChat` is `false`, the runtime is
waiting for the first private DM to the bot.

If `botConfigured` is `false`, set the token again:

```bash
agent-freeway auth telegram --bot-token YOUR_BOT_TOKEN
```

Then restart the daemon and retry `agent-freeway health`.

Logs on the host:

```bash
tail -f ~/.agent-freeway/agent-freeway.log
tail -f ~/.agent-freeway/agent-freeway-crash.log
```

## What Happens After Connecting

- messages sent by the user in Telegram are delivered to the connected runtime
- replies from Claude Code, Codex, or OpenClaw are relayed back into the same Telegram conversation
- the same Telegram DM remains connected until you connect that bot to a different runtime or remove the binding
