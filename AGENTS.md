# Notes for coding agents

- Monorepo with npm workspaces: `packages/server` (Node, TypeScript, ESM) and `packages/web` (React + Vite).
- `packages/server/src/protocol.ts` is the UI/server contract and is imported type-only by the web package. Keep it free of runtime code.
- The Codex app-server protocol can be regenerated for reference with `codex app-server generate-ts --experimental --out /tmp/codex-ts`. `codex-agent.ts` uses a small, hand-picked subset of it.
- Before you finish, run `npm run typecheck`, `npm test`, and `npm run build`.
- To see the UI without credentials, run `npm run mock`.
- Product principles are in README.md. Changes should keep turns feeling instant, keep one thread, and stay calm (no new notifications or badges without a reason).
