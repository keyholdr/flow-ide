# Flow IDE

**A fast, single-threaded collaborator for software engineering.**

AI gave every developer a team, and with it came endless context switching. Flow goes the other way. You get one brilliant partner who keeps pace with your thinking, so you stay on one problem, understand what's being built, and finish the day sharp instead of fried.

## Principles

- **Instant.** Every turn should feel immediate, with a target of under 1 second to the first response. The header measures the first readable text in the browser for new turns. Hover for acknowledgment and first-event timings. Steering has no separate latency score.
- **One thread.** There's one conversation and one problem. There's no multi-agent dashboard.
- **Never leave the user hanging.** Longer work runs in the background while the partner stays responsive in the conversation.
- **The user stays in the loop.** Applied patches stay in the change history. Failed attempts appear separately in the conversation. Shell commands can also change files, so check Git before committing.
- **Calm by default.** No notification noise, and nothing competing for attention.

### Misdirection, for flow

Today's agent tools hide long waits with tricks: progress spinners, parallel tasks, "I'll ping you when it's done." Flow uses the same tricks to the opposite end, which is keeping you *on the problem* rather than off juggling something else:

- Slow work (tests, builds, installs) goes to a **background job** that returns immediately. The partner keeps talking, and the result is handed back into the thread when it lands.
- While a job runs, the partner points you at **something worth reading**, like the function under test or the file it's about to touch. File search (⌘P) and the changes panel (⌘D) are always one keystroke away.
- You can **interject at any time**. A message sent mid-turn steers the running turn instead of queueing behind it.
- The fastest service tier is the default (Codex **ultrafast**). Focused, single-thread work wastes far fewer tokens than agent swarms, which leaves budget for speed.

## How it works

```
 your laptop                                 exe.dev box (cloud VM)
┌────────────────────────────┐   ssh    ┌──────────────────────────────┐
│ browser UI  ⇄  flow server │ ───────▶ │ codex app-server             │
│  (React)    ws   (Node)    │  stdio   │  ├─ edits files, runs shell  │
│                            │ ◀─────── │  ├─ Flow tools: start_job…   │
└────────────────────────────┘  JSON    │  └─ your repo, ~/flow/<repo>-<id> │
                                         └──────────────────────────────┘
```

- **Agent:** [Codex](https://github.com/openai/codex), driven through its `app-server` protocol and signed in with your **ChatGPT plan** (device-code login from the UI). The agent sits behind a small `Agent` interface (`packages/server/src/agent.ts`) so other providers, such as Claude with async tool calling, can slot in.
- **Box:** the agent works on an [exe.dev](https://exe.dev) VM reached with your own SSH key, so the code, edits and commands live in the cloud rather than on your laptop. The VM is the sandbox, which is why Codex runs with full access inside it.
- **Background jobs:** Flow registers its own tools with Codex (`start_job`, `job_status`, `cancel_job`). Jobs run on the box via `command/exec`. For normal completions, Flow delivers a status-only `<flow_job_result>` message, steering an active turn or starting a new one. Logs are available through `job_status`. Jobs use the thread’s effective sandbox. Stopping a turn leaves existing jobs visible and suppresses their automatic follow-ups. Stop a job from its card to terminate it. This is Flow's version of async tool calling.
- **Bring your own keys:** your ChatGPT login lives on your box (in codex's own auth store), and the box is reached with your SSH key. Flow uses a separate Codex home at `~/.flow/codex-home` on the machine running Codex. It links an existing `~/.codex/auth.json` when available. Otherwise the device login uses the new home. Only use trusted boxes and projects.

## Quick start

Use Node 22.12 or newer. For cloud work you need an exe.dev account with your SSH key added and a ChatGPT plan that includes Codex. Verify your first SSH connection to exe.dev using [its published fingerprints](https://exe.dev/docs/faq/host-key). Configure Git access on the box before cloning private repositories.

```bash
git clone https://github.com/keyholdr/flow-ide && cd flow-ide
npm install && npm run build

# Work on an exe.dev box. --create makes it if it doesn't exist; --repo clones on first run.
node packages/server/dist/cli.js --box flow-dev --create --repo https://github.com/you/your-repo
```

Flow opens `http://127.0.0.1:4317` and uses batch-mode SSH. With `--create`, it checks `ssh exe.dev ls --json` before provisioning. If you need to verify a newly created VM's host key, connect with `ssh flow-dev.exe.xyz` interactively first, then rerun Flow. Automatic installation uses Codex 0.175.0. For an existing installation, use Codex 0.165 or newer.

Repositories default to `~/flow/<repo>-<id>` where the suffix identifies the remote. To reuse a previous checkout, pass `--dir '~/flow/your-repo'` together with `--repo`. Flow verifies its origin and leaves mismatched checkouts alone. Use HTTPS or SSH URLs without embedded credentials.

Flow starts no speculative turns. Optional `--warm` lets Codex sample a completed conversation on the first keystroke after four idle minutes. This can consume model quota. The sample is cancelled on submission, and no tool-enabled fallback runs.

Other modes:

```bash
node packages/server/dist/cli.js --local --dir .   # run codex on this machine (workspace-write sandbox)
npm run mock                                       # offline scripted partner, for UI work
node packages/server/dist/cli.js --help            # all options (--tier fast, --model, --effort, …)
```

Keyboard: `Enter` sends, `Shift+Enter` adds a newline, `Esc` closes an open panel or stops the current turn, `⌘/Ctrl+P` finds a file, `⌘/Ctrl+D` toggles the changes panel.

## Development

```bash
npm install
npm run mock -- --no-open --dev & # build and serve the mock, allow Vite on :5173
npm run dev                      # Vite UI on :5173, proxied to the server
npm run typecheck
```

Use `http://localhost:5173` for Vite. Restart the mock after changing server code. The production server only accepts its own loopback origins. Only enable `--dev` when running your own Vite server. After building, `npx --no-install flow --help` also works from this workspace.

Layout

- `packages/server`: the `flow` CLI, the WebSocket server, the codex app-server bridge (`codex-agent.ts`), boxes (`box.ts`), background jobs (`jobs.ts`), and the session state (`session.ts`).
- `packages/web`: the UI, with the conversation, the changes panel, file search and viewer, and the background jobs strip.

## Roadmap

- Claude provider using native [async tool calling](https://platform.claude.com/docs/en/agents-and-tools/tool-use/async-tools)
- Resume the thread across restarts (`thread/resume`)
- Revert a change or a whole turn from the changes panel
- Flow-hosted boxes and team deployments (the paid side of Flow)

## License

Apache-2.0
