# Flow IDE

**A fast, single-threaded collaborator for software engineering.**

AI gave every developer a team, and with it came endless context switching. Flow goes the other way. You get one brilliant partner who keeps pace with your thinking, so you stay on one problem, understand what's being built, and finish the day sharp instead of fried.

## Principles

- **Instant.** Every turn should feel immediate, with a target of under 1 second to the first response. Flow shows that number in the header so it stays honest.
- **One thread.** There's one conversation and one problem. There's no multi-agent dashboard.
- **Never leave the user hanging.** Longer work runs in the background while the partner stays responsive in the conversation.
- **The user stays in the loop.** Every edit shows up as a diff, with a sentence on why it was made.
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
└────────────────────────────┘  JSON    │  └─ your repo, ~/flow/<repo> │
                                         └──────────────────────────────┘
```

- **Agent:** [Codex](https://github.com/openai/codex), driven through its `app-server` protocol and signed in with your **ChatGPT plan** (device-code login from the UI). The agent sits behind a small `Agent` interface (`packages/server/src/agent.ts`) so other providers, such as Claude with async tool calling, can slot in.
- **Box:** the agent works on an [exe.dev](https://exe.dev) VM reached with your own SSH key, so the code, edits and commands live in the cloud rather than on your laptop. The VM is the sandbox, which is why Codex runs with full access inside it.
- **Background jobs:** Flow registers its own tools with Codex (`start_job`, `job_status`, `cancel_job`). Jobs run on the box via `command/exec`. When one finishes, Flow delivers a `<flow_job_result>` message into the thread, steering the running turn if there is one or starting a new turn if not. This is Flow's version of async tool calling.
- **Bring your own keys:** your ChatGPT login lives on your box (in codex's own auth store), and the box is reached with your SSH key. Flow stores no credentials.

## Quick start

Requirements: Node 22 or newer, an exe.dev account with your SSH key added, and a ChatGPT plan that includes Codex.

```bash
git clone https://github.com/keyholdr/flow-ide && cd flow-ide
npm install && npm run build

# Work on an exe.dev box. --create makes it if it doesn't exist; --repo clones on first run.
node packages/server/dist/cli.js --box flow-dev --create --repo https://github.com/you/your-repo
```

Flow installs `codex` on the box if needed, opens `http://127.0.0.1:4317`, and asks you to sign in with ChatGPT the first time.

Other modes:

```bash
node packages/server/dist/cli.js --local --dir .   # run codex on this machine (workspace-write sandbox)
npm run mock                                       # offline scripted partner, for UI work
node packages/server/dist/cli.js --help            # all options (--tier fast, --model, --effort, …)
```

Keyboard: `Enter` sends, `Shift+Enter` adds a newline, `Esc` stops the partner, `⌘/Ctrl+P` finds a file, `⌘/Ctrl+D` toggles the changes panel.

## Development

```bash
npm install
npm run mock -- --no-open &      # flow server with the mock partner on :4317
npm run dev                      # Vite UI on :5173, proxied to the server
npm test                         # bridge tests against a fake app-server
npm run typecheck
```

Layout:

- `packages/server`: the `flow` CLI, the WebSocket server, the codex app-server bridge (`codex-agent.ts`), boxes (`box.ts`), background jobs (`jobs.ts`), and the session state (`session.ts`).
- `packages/web`: the UI, with the conversation, the changes panel, file search and viewer, and the background jobs strip.

## Roadmap

- Claude provider using native [async tool calling](https://platform.claude.com/docs/en/agents-and-tools/tool-use/async-tools)
- Resume the thread across restarts (`thread/resume`)
- Revert a change or a whole turn from the changes panel
- Flow-hosted boxes and team deployments (the paid side of Flow)

## License

Apache-2.0
