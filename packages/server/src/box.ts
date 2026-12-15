import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, posix } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export interface Box {
  readonly label: string;
  prepare(log: (line: string) => void): Promise<string>;
  spawnAppServer(cwd: string): ChildProcess;
  readFile(cwd: string, path: string): Promise<string>;
}

const PATH_PREFIX = 'export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"';
const FLOW_CODEX_HOME = ".flow/codex-home";
const DISABLED_FEATURES = ["apps", "plugins", "remote_plugin", "image_generation"];
const APP_SERVER_ARGS = ["app-server", ...DISABLED_FEATURES.flatMap((f) => ["--disable", f])];
const ISOLATE_CODEX = `set -e
umask 077
mkdir -p "$HOME/${FLOW_CODEX_HOME}"
[ -e "$HOME/${FLOW_CODEX_HOME}/config.toml" ] || : > "$HOME/${FLOW_CODEX_HOME}/config.toml"
if [ ! -e "$HOME/${FLOW_CODEX_HOME}/auth.json" ] && [ -e "$HOME/.codex/auth.json" ]; then ln -s "$HOME/.codex/auth.json" "$HOME/${FLOW_CODEX_HOME}/auth.json"; fi`;

function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

interface Result { code: number; out: string; err: string }

function run(cmd: string, args: string[], input = "", timeout = 30_000): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { timeout, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (err = (err + d).slice(-4096)));
    child.on("error", (e) => resolve({ code: 127, out, err: String(e) }));
    child.stdin.on("error", (e) => (err += e.message));
    child.on("close", (code) => resolve({ code: code ?? 1, out, err: err || (code === null ? "Command timed out" : "") }));
    child.stdin.end(input);
  });
}

const INSTALL_CODEX = `
set -e
${PATH_PREFIX}
if ! command -v codex >/dev/null; then
  if ! command -v npm >/dev/null || ! npm install -g --prefix "$HOME/.local" @openai/codex@0.175.0 >/dev/null; then
    case "$(uname -m)" in
      x86_64|amd64) arch=x86_64; digest=9ed2110b4f0a2792faa7ee5a6bec2c56c14204470affbdef0f03c4c184299c42 ;;
      aarch64|arm64) arch=aarch64; digest=c0a23098ae235cb4336e04fe86a19dc0ffc81bcbcc07f7c1cc5e39dc88e11bad ;;
      *) echo "Unsupported CPU architecture" >&2; exit 1 ;;
    esac
    tmp=$(mktemp -d)
    trap 'rm -rf -- "$tmp"' EXIT
    bin="codex-$arch-unknown-linux-musl"
    curl -fsSL "https://github.com/openai/codex/releases/download/rust-v0.175.0/$bin.tar.gz" -o "$tmp/archive"
    echo "$digest  $tmp/archive" | sha256sum -c - >&2
    tar -xzf "$tmp/archive" -C "$tmp" "$bin"
    install -Dm755 "$tmp/$bin" "$HOME/.local/bin/codex"
  fi
fi
codex --version
`;

function checkVersion(out: string, log: (line: string) => void) {
  const match = /codex-cli (\d+)\.(\d+)\.\d+/.exec(out);
  if (!match || (+match[1] === 0 && +match[2] < 165)) {
    throw new Error("Flow requires Codex 0.165 or newer. Install @openai/codex@0.175.0.");
  }
  log(match[0]);
}

const PREVIEW_LIMIT = 1_000_000;
function preview(buf: Buffer) {
  if (buf.length > PREVIEW_LIMIT) throw new Error("File exceeds the 1 MB preview limit.");
  if (buf.includes(0)) throw new Error("Cannot preview a binary file.");
  return buf.toString("utf8");
}

export function projectPath(root: string, path: string) {
  const full = posix.resolve(root, path);
  const rel = posix.relative(root, full);
  if (rel === ".." || rel.startsWith("../") || /[\0\r\n]/.test(path)) throw new Error("Outside the project");
  return full;
}

export async function readLocalFile(root: string, path: string) {
  const dir = await realpath(root);
  const file = projectPath(dir, await realpath(projectPath(dir, path)));
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("Select a regular file.");
    if (info.size > PREVIEW_LIMIT) throw new Error("File exceeds the 1 MB preview limit.");
    const data = Buffer.alloc(info.size + 1);
    const { bytesRead } = await handle.read(data);
    if (bytesRead > info.size) throw new Error("File changed while reading. Open it again.");
    return preview(data.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

function repoIdentity(repo: string) {
  const scp = /^([^/@:]+@)?([^/:]+):(.+)$/.exec(repo);
  const url = !repo.includes("://") && scp ? new URL(`ssh://${scp[1] ?? ""}${scp[2]}/${scp[3]}`) : new URL(repo);
  const path = url.pathname.replace(/\/+$/, "").replace(/\.git$/, "");
  if (!["https:", "ssh:"].includes(url.protocol) || !path || url.password || (url.protocol === "https:" && url.username) || url.search || url.hash) {
    throw new Error("Use an HTTPS or SSH repository URL without embedded credentials.");
  }
  return url.host + path;
}

export interface ExeDevOptions {
  name: string;
  host?: string;
  repo?: string;
  dir?: string;
  create: boolean;
}

const SSH = ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15"];

export class ExeDevBox implements Box {
  readonly label: string;
  private host: string;

  constructor(private opts: ExeDevOptions) {
    this.host = opts.host ?? `${opts.name}.exe.xyz`;
    if (!/^[a-zA-Z0-9][a-zA-Z0-9-]*$/.test(opts.name) || !/^[\w.][\w.@:-]*$/.test(this.host)) throw new Error("Invalid box or SSH host.");
    this.label = `exe.dev:${opts.name}`;
  }

  private ssh(script: string, timeout?: number) {
    return run("ssh", [...SSH, this.host, "bash -s"], script, timeout);
  }

  private async createIfMissing(log: (line: string) => void) {
    const list = await run("ssh", [...SSH, "exe.dev", "ls --json"]);
    if (list.code) throw new Error(`Cannot list boxes. Verify your first SSH connection to exe.dev.\n${list.err}`);
    const data = JSON.parse(list.out);
    const boxes = Array.isArray(data) ? data : data?.vms;
    if (!Array.isArray(boxes) || boxes.some((vm) => typeof vm?.name !== "string")) {
      throw new Error("Cannot verify the list of exe.dev boxes. Check ssh exe.dev ls --json.");
    }
    if (boxes.some((vm) => vm.name === this.opts.name)) return false;
    log(`Creating exe.dev box "${this.opts.name}"…`);
    const created = await run("ssh", [...SSH, "exe.dev", "new", `--name=${this.opts.name}`]);
    if (created.code) throw new Error(`ssh exe.dev new failed: ${created.err || created.out}`);
    return true;
  }

  async prepare(log: (line: string) => void): Promise<string> {
    const { repo, create, host } = this.opts;
    const key = repo && repoIdentity(repo);
    const suffix = key && createHash("sha256").update(key).digest("hex").slice(0, 12);
    const dir = this.opts.dir ?? (key ? `~/flow/${posix.basename(key)}-${suffix}` : "~/flow");
    if (!dir || /[\r\n\0]/.test(dir)) throw new Error("Invalid working directory.");
    const created = create && !host && await this.createIfMissing(log);
    log(`Connecting to ${this.host}…`);
    let probe = await this.ssh("echo ok");
    for (let i = 0; created && probe.code && i < 4; i++) {
      if (/permission denied|host key verification/i.test(probe.err)) break;
      await delay(500 * 2 ** i);
      probe = await this.ssh("echo ok");
    }
    if (probe.code) throw new Error(`SSH to ${this.host} failed. Verify the host key and access with ssh ${this.host}.\n${probe.err}`);

    log("Checking codex on the box…");
    const install = await this.ssh(INSTALL_CODEX, 180_000);
    if (install.code) throw new Error(`Couldn't install codex on the box:\n${install.err}`);
    checkVersion(install.out, log);

    const setup = [
      ISOLATE_CODEX,
      `dir=${dir.startsWith("~/") ? `"$HOME"/${shQuote(dir.slice(2))}` : shQuote(dir)}`,
      'mkdir -p -- "$(dirname -- "$dir")"',
      repo
        ? `if [ ! -e "$dir/.git" ]; then GIT_TERMINAL_PROMPT=0 git clone -- ${shQuote(repo)} "$dir" >&2; fi`
        : 'mkdir -p -- "$dir"',
      'cd -P -- "$dir"',
      'printf "FLOW_DIR=%s\\n" "$PWD"',
      ...(repo ? [
        'test "$(git rev-parse --show-toplevel)" = "$PWD"',
        'origin=$(git remote get-url origin)',
        'printf "FLOW_ORIGIN=%s\\n" "$origin"',
      ] : []),
    ].join("\n");
    const res = await this.ssh(setup, 180_000);
    const cwd = /^FLOW_DIR=(\/.+)$/m.exec(res.out)?.[1];
    if (res.code || !cwd) throw new Error("Couldn't prepare the working directory. Check its path, Git root and repository access on the box.");
    if (key) {
      let actual: string | undefined;
      try {
        actual = repoIdentity(/^FLOW_ORIGIN=(.+)$/m.exec(res.out)?.[1] ?? "");
      } catch { /* Never include a remote's credentials in an error. */ }
      if (key !== actual) throw new Error(`Repository mismatch at ${cwd}. Check origin or use a different --dir. No files were changed in the checkout.`);
    }
    return cwd;
  }

  async readFile(cwd: string, path: string): Promise<string> {
    // Validate the opened descriptor on the VM before transferring any data.
    const res = await this.ssh(`set -e
cd -P -- ${shQuote(cwd)}
file=${shQuote(projectPath(cwd, path))}
test -f "$file"
exec 3<"$file"
target=$(readlink -f "/proc/$$/fd/3")
[[ "$target" == "$PWD/"* && -f /proc/$$/fd/3 ]]
printf 'FLOW_DATA='
head -c ${PREVIEW_LIMIT + 1} <&3 | base64 -w0
`);
    const data = /^FLOW_DATA=([A-Za-z0-9+/=]*)$/m.exec(res.out)?.[1];
    if (res.code || data === undefined) throw new Error("Cannot read this project file.");
    return preview(Buffer.from(data, "base64"));
  }

  spawnAppServer(cwd: string): ChildProcess {
    const remote = `${PATH_PREFIX}; export CODEX_HOME="$HOME/${FLOW_CODEX_HOME}"; cd ${shQuote(cwd)} && exec codex ${APP_SERVER_ARGS.join(" ")}`;
    return spawn("ssh", [...SSH, "-o", "ServerAliveInterval=30", this.host, remote], { stdio: "pipe" });
  }
}

export class LocalBox implements Box {
  readonly label = "local";
  constructor(private dir: string) {}

  async prepare(log: (line: string) => void): Promise<string> {
    const cwd = await realpath(this.dir);
    if (!(await stat(cwd)).isDirectory()) throw new Error(`Not a directory: ${cwd}`);
    const v = await run("codex", ["--version"]);
    if (v.code !== 0) throw new Error("codex is not installed locally. Install it with: npm i -g @openai/codex");
    checkVersion(v.out, log);
    const iso = await run("bash", ["-c", ISOLATE_CODEX]);
    if (iso.code !== 0) throw new Error(`Couldn't set up Flow's codex home:\n${iso.err}`);
    return cwd;
  }

  readFile = readLocalFile;

  spawnAppServer(cwd: string): ChildProcess {
    return spawn("codex", APP_SERVER_ARGS, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, CODEX_HOME: join(homedir(), FLOW_CODEX_HOME) },
    });
  }
}
