# ticlawk

## Configure the Adapter

1. Configure the adapter on the host:

```bash
agent-freeway config set adapter ticlawk
```

2. Start `agent-freeway`.

If the daemon is installed as a user service, restart it after changing the
adapter:

Linux:

```bash
systemctl --user restart agent-freeway
```

macOS:

```bash
launchctl kickstart -k gui/$(id -u)/agent-freeway
```

3. Open ticlawk.
4. Tap `Add Agent`.
5. Choose the runtime you want to connect.
6. Copy the 6-digit code shown there.
7. Store that setup code locally:

```bash
agent-freeway auth ticlawk --code YOUR_CODE
```

If you already have credentials and want to override them manually, the config
keys still exist:

```bash
agent-freeway config set ticlawk.api-url YOUR_API_URL
agent-freeway config set ticlawk.connector-api-key YOUR_CONNECTOR_API_KEY
```

## Choose a Workdir, Then Optionally Resume a Session

For Claude Code and Codex, the required input is the local project directory:

- `--workdir /path/to/project`

`--session-id` is optional. Use it only when you want ticlawk to continue an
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

- use the logical OpenClaw agent name you want ticlawk to talk to
- `main` is the usual default
- if you already have a session key like `agent:research:main`, connect with `--agent-id research`

## Connect on the Runtime Machine

Run `agent-freeway connect ...` on the same machine where Claude Code, Codex, or
OpenClaw is running.

Claude Code:

```bash
agent-freeway connect --adapter ticlawk --workdir /path/to/project

# optional: resume an existing session
agent-freeway connect --adapter ticlawk --workdir /path/to/project --session-id YOUR_SESSION_ID
```

Codex:

```bash
agent-freeway connect --adapter ticlawk --type codex --workdir /path/to/project

# optional: resume an existing session
agent-freeway connect --adapter ticlawk --type codex --workdir /path/to/project --session-id YOUR_SESSION_ID
```

OpenClaw:

```bash
agent-freeway connect --adapter ticlawk --type openclaw --agent-id YOUR_AGENT_ID
```

`auth` stores the short-lived 6-digit code locally. `connect`
then uses that stored code to finish the pairing exchange and attach the chosen
runtime.

## How Connection Works

- ticlawk generates a short-lived setup code for the current user
- `agent-freeway auth ticlawk --code ...` stores that code locally
- `agent-freeway connect --adapter ticlawk ...` exchanges it for a persistent local API key
- the selected runtime is linked to a remote `channelId`
- the local daemon stores the credential in `~/.agent-freeway/.config`

## What You Should See Next

1. Run:

```bash
agent-freeway connect --adapter ticlawk --workdir /path/to/project
```

2. Open the connected agent channel in ticlawk.
3. Send `hello`.
4. The runtime reply should appear in that same channel.
5. `agent-freeway health` should show `"apiKey": true`.

## Troubleshooting

Start with:

```bash
agent-freeway health
```

Expected shape:

```json
{
  "ok": true,
  "adapter": "ticlawk",
  "apiKey": true,
  "gatewayConnected": true
}
```

If `apiKey` is `false`, the local host never finished the connect flow. Open
ticlawk, get a fresh 6-digit code, rerun
`agent-freeway auth ticlawk --code ...`, then rerun
`agent-freeway connect ...`.

If you are connecting OpenClaw and `gatewayConnected` is `false`, the local
OpenClaw gateway is not reachable on `127.0.0.1:18789` yet.

Logs on the host:

```bash
tail -f ~/.agent-freeway/agent-freeway.log
tail -f ~/.agent-freeway/agent-freeway-crash.log
```

## What Happens After Connecting

- messages sent by the user in ticlawk are delivered to the connected runtime
- replies from Claude Code, Codex, or OpenClaw are relayed back into ticlawk
- the same `channelId` continues to represent that connected agent afterward
