# Dokima's fork of pi

This branch (`dokima`) is the [pi](https://github.com/earendil-works/pi) coding agent with the small changes
[Dokima](https://github.com/dokima-lab/dokima) needs. Dokima is an assistant for lab instrument data; see its
repository for the design. pi is MIT-licensed, and so is this fork.

Base: **pi v1.8.0**. Dokima's own version: `dokima 0.1.0-dev (pi 1.8.0)`.

## What this fork changes

- The program is called `dokima` and keeps its files in `~/.dokima/agent/` and a project's `.dokima/` folder.
- It can only **read** files (`read`, `grep`, `find`, `ls`). Every other tool call (bash, edit, write,
  codemode, MCP tools, tools from other extensions) is refused, even when switched on with `--tools` and
  even with `--no-extensions`. This lasts until Dokima's safety sandbox exists.
- It sends nothing to pi's servers on its own: no version check, no model catalogue, no `/share`, no `/bug`.
  It always runs in pi's offline mode (`PI_OFFLINE=1`). `dokima update` explains how to update instead of
  installing pi.
- It uses a short system prompt for lab data instead of pi's coding prompt.
- ripgrep and fd are fetched from their GitHub releases on first start if they are missing, as pi does.
- **Raw data files (week 2).** A project lists the user's raw data files in `raw.json` (path, real path,
  path relative to the project, SHA-256, size; ids R1, R2, … never reused). The files are only read, never
  copied, moved or written. The model adds files with the `add_raw_files` tool (allowed: it writes only
  `raw.json`); the user has `/raw`, `/raw add`, `/raw remove`, `/raw locate`, `/raw relink` and `/raw accept`.
  Every listed file is fully fingerprinted at session start (network drives: size only), and files the model
  read or searched are checked again after each run. Problems (missing, changed, still being written,
  unreadable) are explained with a next step, on screen or on stderr with `-p`, and the model is told once.
  Missing files are looked for nearby, but only the user relinks them. The project's `.dokima/` folder holds
  only a lock file; Dokima never writes `.dokima/settings.json` (that would make pi ask whether to trust the
  project).

Dokima's code lives in new files; upstream files get one-line edits marked `// DOKIMA:`.

### New files

| File | What it is |
|---|---|
| `packages/coding-agent/src/dokima/launcher.ts` | Entry point: `--version`, `update`, fetching ripgrep/fd, offline mode, then pi's `main()` with Dokima's extension |
| `packages/coding-agent/src/dokima/extension.ts` | The read-only allow-list and the system prompt |
| `packages/coding-agent/src/dokima/messages.ts` | Version, prompt and every user-facing message |
| `packages/coding-agent/src/dokima/providers.ts` | Which of pi's built-in providers Dokima offers (all but Radius) |
| `packages/coding-agent/src/dokima/workspace/` | Raw data files: `raw.json` (manifest.ts), fingerprints, adding, checks, finding moved files, `/raw` and `add_raw_files` (extension.ts), their messages |
| `packages/coding-agent/test/dokima/` | Dokima's tests (fake model server, network logger, a fixture extension with a writing tool) |
| `packages/coding-agent/test/dokima/expected-upstream-failures.txt` | pi tests that fail only because of the fork's deliberate changes (see below) |
| `scripts/dokima-check-test-results.mjs` | Compares pi's test results against that list |
| `.github/workflows/dokima-ci.yml` | Dokima's CI (Ubuntu, macOS, Windows) |
| `DOKIMA-FORK.md` | This file |

### Upstream files changed

| File | Change | Why |
|---|---|---|
| `packages/coding-agent/package.json` | `bin` → `dokima`; `piConfig` → `{ "name": "dokima", "configDir": ".dokima" }` | pi's documented way to rename a fork |
| `package-lock.json`, `packages/coding-agent/install-lock/package-lock.json` | Regenerated (`bin` name) | Follows from the rename |
| `packages/coding-agent/src/cli.ts` | Calls `startDokima()` instead of `main()` | Dokima's code runs inside pi's normal bundle |
| `packages/coding-agent/src/rpc-entry.ts` | Calls `startDokima(["--mode", "rpc", ...])` instead of `main()` | pi publishes this second entry point; it must get the same guard and offline mode |
| `packages/coding-agent/src/core/model-runtime.ts` | Built-in providers filtered by `dokimaOffersProvider` (one argument + import) | Leaves out Radius, pi's hosted provider, which talks to pi's servers |
| `packages/coding-agent/src/core/settings-manager.ts` | `DEFAULT_TOOL_NAMES` → read, grep, find, ls | Read-only by default; the `defaultTools` setting and `--tools` still work as documented |
| `packages/coding-agent/src/cli/args.ts` | `--help` description and `--system-prompt` default describe Dokima | pi's text promised bash, edit and write tools |
| `packages/coding-agent/src/core/slash-commands.ts` | `/share` and `/bug` removed from the list | They upload the session |
| `packages/coding-agent/src/modes/interactive/session-share.ts` | First line of `shareSession()` refuses | Even typed by hand, `/share` uploads nothing |
| `packages/coding-agent/src/modes/interactive/bug-report.ts` | First line of `reportBug()` refuses | Even typed by hand, `/bug` uploads nothing |
| `.github/workflows/*` | pi's 16 workflows removed | They would run in the fork (releases, nightly jobs); only `dokima-ci.yml` runs |
| `README.md` | A note at the top | Says what this fork is |
| `SECURITY.md` | Dokima's policy | pi's would send reports to pi's team |

The package's npm `name` stays pi's until Dokima is published (renaming it now would break the lockfile
and the other workspace packages).

### Environment variables

`PI_CODING_AGENT_DIR` and `PI_CODING_AGENT_SESSION_DIR` become `DOKIMA_CODING_AGENT_DIR` and
`DOKIMA_CODING_AGENT_SESSION_DIR` (they follow the app name). All other `PI_*` variables keep their names,
for example `PI_OFFLINE`, `PI_TELEMETRY` and `PI_SKIP_VERSION_CHECK`.

## Known gaps

- The allow-list trusts tool names. An extension the user installs could replace `read` with a tool that
  writes, and because Dokima's extension loads last, another extension's `tool_call` handler runs first and
  could change the call. If Dokima's own extension failed to load, nothing would be refused. Dokima's
  sandbox (planned) is the real protection.
- Offline mode also switches off model discovery: an OpenAI-compatible endpoint's models must be listed in
  `models.json`. It also stops `dokima install`/`update` of pi packages from reaching npm or git.
- The user's own `!command` shell runs without limits. It is the user acting, like a terminal.
- pi's SDK (`createAgentSession` and friends, used by programs that import the package) does not go through
  the launcher, so it has no guard and no offline mode. `dokima --mode rpc` and the `rpc-entry` export do.
- Many texts still say "pi" (for example crash hints that mention `/bug`, and the bundled docs).
- `dokima install` can still add pi packages; their tools are refused by the allow-list.
- Network drives: `\\server\share` paths are recognised on Windows, network mounts on macOS and Linux, but
  not Windows drive letters mapped to a share; those are treated as local (fully checked, no warning).
- A file named `raw.json` that is not Dokima's list (another program's) is left alone: that folder cannot be
  a Dokima project, and Dokima says so.
- A `--tools` list that leaves out `add_raw_files` takes it away from the model; `/raw add` still works.
- Every check reads the whole file (no cache): very large raw data makes session start slower.
- pi stores sessions by the project's path, so a moved project starts without its earlier sessions.

## Building and testing

```bash
npm ci --ignore-scripts          # never run pi's prepare script (it installs git hooks)
npm run hydrate:model-data       # downloads public model lists; needs internet
npm run build:offline
cd packages/coding-agent
npx vitest --run test/dokima     # Dokima's tests
node dist/bundle/cli.js --version
```

The tests start the CLI as a separate process with a temporary home folder, so they never touch your real
`~/.pi` or `~/.dokima`. Set `DOKIMA_CLI=/path/to/cli.js` to test a built or installed copy instead of the
source, and `DOKIMA_REQUIRE_SEARCH_TOOLS=1` to fail (instead of skip) when ripgrep or fd is missing.

### pi's own tests

pi's tests still run in CI. Some fail in the fork only because of its deliberate changes: they expect the
name `pi` (a `.pi` folder, a `pi` command), pi's default tools (bash, edit, write), or `/share` and `/bug`
to upload, or pi's hosted provider (Radius). They are listed in
`packages/coding-agent/test/dokima/expected-upstream-failures.txt`. `scripts/dokima-check-test-results.mjs`
fails CI when any other test fails, and reports listed tests that pass again (remove them from the list).

## Merging a new pi release

1. `git fetch upstream --tags` and `git merge <tag>` on `dokima`. Never push upstream tags.
2. If pi changed one of its workflow files, git reports a conflict: delete the file again (`git rm`).
   Check for new files in `.github/workflows/` and delete them too.
3. Resolve conflicts in the files listed above; keep every `// DOKIMA:` line.
4. `npm install --package-lock-only --ignore-scripts` and `node scripts/generate-coding-agent-install-lock.mjs`.
5. Read the release's **Breaking Changes** for `piConfig`, `bin`, extension events (`tool_call`,
   `before_agent_start`), `DEFAULT_TOOL_NAMES`, `/share`, `/bug` and `PI_OFFLINE`.
6. Look for new network calls: `git diff <old>..<new> -- packages | grep -E '^\+.*https://'`, and for
   `trackingId` or analytics.
7. Build, run Dokima's tests and pi's tests; update the expected-failures list only for name-related failures.
8. Update "Base" at the top of this file. (`dokima --version` reads pi's version from `package.json` by itself.)
