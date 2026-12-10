import { spawn, type ChildProcess } from "node:child_process";

/**
 * A Box is the machine the agent works on. The agent's edits, commands and
 * background jobs all happen there, never on the user's laptop (unless they
 * explicitly choose the local box for development).
 */
export interface Box {
  readonly label: string;
  /** Install or verify what the agent needs, reporting progress lines. Returns the working directory. */
  prepare(log: (line: string) => void): Promise<string>;
  /** Start `codex app-server` on the box with stdio piped back to us. */
  spawnAppServer(cwd: string): ChildProcess;
}

const PATH_PREFIX = 'export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"';

function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

function run(cmd: string, args: string[], opts: { input?: string } = {}): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", (e) => resolve({ code: 127, out: out + String(e) }));
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
    child.stdin.end(opts.input ?? "");
  });
}

/** Script that makes sure `codex` exists on a Linux box, without needing root. */
const INSTALL_CODEX = `
set -e
${PATH_PREFIX}
if command -v codex >/dev/null 2>&1; then echo "codex: $(codex --version)"; exit 0; fi
if command -v npm >/dev/null 2>&1; then
  echo "Installing @openai/codex with npm…"
  npm install -g --prefix "$HOME/.local" @openai/codex >/dev/null 2>&1 && { echo "codex: $(codex --version)"; exit 0; }
fi
echo "Installing codex binary from GitHub releases…"
arch=$(uname -m); case "$arch" in x86_64|amd64) t=x86_64;; aarch64|arm64) t=aarch64;; *) echo "unsupported arch $arch"; exit 1;; esac
mkdir -p "$HOME/.local/bin"
curl -fsSL "https://github.com/openai/codex/releases/latest/download/codex-$t-unknown-linux-musl.tar.gz" | tar -xz -C "$HOME/.local/bin"
mv "$HOME/.local/bin/codex-$t-unknown-linux-musl" "$HOME/.local/bin/codex" 2>/dev/null || true
chmod +x "$HOME/.local/bin/codex"
echo "codex: $(codex --version)"
`;

export interface ExeDevOptions {
  name: string;
  /** SSH host for the box. Defaults to <name>.exe.xyz. */
  host?: string;
  /** Git URL to clone into the box on first use. */
  repo?: string;
  /** Working directory on the box. Defaults to ~/flow/<repo-name> or ~/flow. */
  dir?: string;
  /** Create the box with `ssh exe.dev new` when it doesn't answer. */
  create: boolean;
}

/** A VM on exe.dev, reached with the user's own SSH key. */
export class ExeDevBox implements Box {
  readonly label: string;
  private host: string;

  constructor(private opts: ExeDevOptions) {
    this.host = opts.host ?? `${opts.name}.exe.xyz`;
    this.label = `exe.dev:${opts.name}`;
  }

  private ssh(script: string) {
    return run("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", this.host, "bash -s"], { input: script });
  }

  async prepare(log: (line: string) => void): Promise<string> {
    log(`Connecting to ${this.host}…`);
    let probe = await this.ssh("echo ok");
    if (probe.code !== 0) {
      if (!this.opts.create) {
        throw new Error(`Can't reach ${this.host} over SSH:\n${probe.out.trim()}\nCreate it with: ssh exe.dev new --name=${this.opts.name}`);
      }
      log(`Creating exe.dev box "${this.opts.name}"…`);
      const created = await run("ssh", ["-o", "BatchMode=yes", "exe.dev", "new", `--name=${this.opts.name}`]);
      if (created.code !== 0) throw new Error(`ssh exe.dev new failed:\n${created.out.trim()}`);
      probe = await this.ssh("echo ok");
      if (probe.code !== 0) throw new Error(`Box created but ${this.host} is not reachable yet:\n${probe.out.trim()}`);
    }

    log("Checking codex on the box…");
    const install = await this.ssh(INSTALL_CODEX);
    if (install.code !== 0) throw new Error(`Couldn't install codex on the box:\n${install.out.trim()}`);
    log(install.out.trim().split("\n").pop() ?? "codex ready");

    const repoName = this.opts.repo?.split("/").pop()?.replace(/\.git$/, "");
    const dir = this.opts.dir ?? (repoName ? `~/flow/${repoName}` : "~/flow");
    const setup = [
      "set -e",
      `dir=${dir.startsWith("~/") ? `"$HOME/${dir.slice(2)}"` : shQuote(dir)}`,
      'mkdir -p "$(dirname "$dir")"',
      this.opts.repo
        ? `if [ ! -d "$dir/.git" ]; then echo "Cloning ${this.opts.repo}…"; git clone ${shQuote(this.opts.repo)} "$dir"; fi`
        : 'mkdir -p "$dir"',
      'cd "$dir" && pwd',
    ].join("\n");
    const res = await this.ssh(setup);
    if (res.code !== 0) throw new Error(`Couldn't prepare the working directory:\n${res.out.trim()}`);
    const lines = res.out.trim().split("\n");
    for (const l of lines.slice(0, -1)) log(l);
    return lines[lines.length - 1];
  }

  spawnAppServer(cwd: string): ChildProcess {
    const remote = `${PATH_PREFIX}; cd ${shQuote(cwd)} && exec codex app-server`;
    return spawn("ssh", ["-T", "-o", "BatchMode=yes", "-o", "ServerAliveInterval=30", this.host, remote], {
      stdio: ["pipe", "pipe", "pipe"],
    });
  }
}

/** Runs codex on this machine. Useful for developing Flow itself. */
export class LocalBox implements Box {
  readonly label = "local";
  constructor(private dir: string) {}

  async prepare(log: (line: string) => void): Promise<string> {
    const v = await run("codex", ["--version"]);
    if (v.code !== 0) throw new Error("codex is not installed locally. Install it with: npm i -g @openai/codex");
    log(v.out.trim());
    return this.dir;
  }

  spawnAppServer(cwd: string): ChildProcess {
    return spawn("codex", ["app-server"], { cwd, stdio: ["pipe", "pipe", "pipe"] });
  }
}
