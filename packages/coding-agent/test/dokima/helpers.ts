/**
 * Dokima test helpers: run the `dokima` CLI as a separate process with a temporary home folder
 * (never the real ~/.pi or ~/.dokima), a fake OpenAI-compatible model server, and a network logger.
 *
 * By default the CLI runs from source (src/cli.ts, like pi's own process tests). Set DOKIMA_CLI to the
 * path of a built or installed cli.js to test that instead (CI does this on macOS and Windows).
 */

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const sourceCli = resolve(__dirname, "../../src/cli.ts");
const sourceRpcEntry = resolve(__dirname, "../../src/rpc-entry.ts");
const sourceResolverUrl = pathToFileURL(resolve(__dirname, "../../src/experimental/source-resolver.ts")).href;
const netLoggerUrl = pathToFileURL(resolve(__dirname, "net-logger.mjs")).href;

export interface RunResult {
	stdout: string;
	stderr: string;
	code: number | null;
	/** Every network connection and DNS lookup the process made, one per line. */
	network: string[];
}

export interface TestHome {
	root: string;
	home: string;
	project: string;
	agentDir: string;
	cleanup(): void;
}

export function createTestHome(): TestHome {
	const root = mkdtempSync(join(tmpdir(), "dokima-test-"));
	const home = join(root, "home");
	const project = join(root, "project");
	mkdirSync(home, { recursive: true });
	mkdirSync(project, { recursive: true });
	return {
		root,
		home,
		project,
		agentDir: join(home, ".dokima", "agent"),
		cleanup: () => rmSync(root, { recursive: true, force: true }),
	};
}

/** Place empty files where Dokima keeps ripgrep and fd, so startup needs no download. */
export function stubSearchTools(testHome: TestHome): void {
	const bin = join(testHome.agentDir, "bin");
	mkdirSync(bin, { recursive: true });
	const ext = process.platform === "win32" ? ".exe" : "";
	writeFileSync(join(bin, `rg${ext}`), "");
	writeFileSync(join(bin, `fd${ext}`), "");
}

export function writeFakeProvider(testHome: TestHome, baseUrl: string): void {
	mkdirSync(testHome.agentDir, { recursive: true });
	writeFileSync(
		join(testHome.agentDir, "models.json"),
		JSON.stringify({
			providers: {
				fakelab: {
					name: "Fake lab endpoint",
					baseUrl,
					apiKey: "not-a-real-key",
					api: "openai-completions",
					models: [{ id: "fake-model", name: "Fake", reasoning: false, contextWindow: 32000, maxTokens: 1000 }],
				},
			},
		}),
	);
}

export function systemHas(command: string): boolean {
	const result = spawnSync(command, ["--version"], { stdio: "ignore" });
	return result.status === 0;
}

export async function runDokima(
	testHome: TestHome,
	args: string[],
	options: {
		env?: Record<string, string | undefined>;
		timeoutMs?: number;
		stdinOpenMs?: number;
		/** Lines written to stdin at the start (stdin stays open for stdinOpenMs). */
		stdinLines?: string[];
		/** Which entry point to run: the `dokima` command (default) or pi's published RPC entry. */
		entry?: "cli" | "rpc-entry";
		/** Run in a pseudo-terminal (interactive mode) until timeoutMs, then stop it. macOS and Linux only. */
		terminal?: boolean;
	} = {},
): Promise<RunResult> {
	const netLog = join(testHome.root, `net-${Date.now()}-${Math.random().toString(36).slice(2)}.log`);
	writeFileSync(netLog, "");
	const cli = process.env.DOKIMA_CLI;
	const rpcEntry = options.entry === "rpc-entry";
	const nodeArgs = cli
		? [rpcEntry ? join(dirname(cli), "rpc-entry.js") : cli]
		: ["--import", sourceResolverUrl, rpcEntry ? sourceRpcEntry : sourceCli];

	const env: Record<string, string | undefined> = { ...process.env };
	for (const name of Object.keys(env)) {
		if (/^(PI|DOKIMA)_/.test(name)) delete env[name];
	}
	Object.assign(env, {
		HOME: testHome.home,
		USERPROFILE: testHome.home,
		DOKIMA_NET_LOG: netLog,
		NODE_OPTIONS: `--import=${netLoggerUrl}`,
		...options.env,
	});

	const command = [process.execPath, ...nodeArgs, ...args];
	if (options.terminal) env.TERM = "xterm-256color";
	// `script` gives the process a pseudo-terminal. Its input comes from `sleep`, a plain pipe that stays
	// open (macOS's `script` refuses Node's socket pipes, and end of input would reach the program as Ctrl+D).
	// The whole process group is stopped when the time is up.
	const quoted = command.map(shellQuote).join(" ");
	const seconds = Math.ceil((options.timeoutMs ?? 8000) / 1000) + 30;
	const scriptCommand =
		process.platform === "darwin" ? `script -q /dev/null ${quoted}` : `script -qec ${shellQuote(quoted)} /dev/null`;
	const [file, fileArgs] = options.terminal
		? ["/bin/sh", ["-c", `sleep ${seconds} | ${scriptCommand}`]]
		: [command[0], command.slice(1)];
	const child = spawn(file, fileArgs, {
		cwd: testHome.project,
		env,
		stdio: [options.stdinOpenMs ? "pipe" : "ignore", "pipe", "pipe"],
		detached: options.terminal === true,
	});
	const stop = () => {
		if (!options.terminal || child.pid === undefined) return child.kill();
		for (const signal of ["SIGTERM", "SIGKILL"] as const) {
			setTimeout(
				() => {
					try {
						process.kill(-child.pid!, signal);
					} catch {
						// Already gone.
					}
				},
				signal === "SIGTERM" ? 0 : 3000,
			);
		}
	};
	// Some modes (rpc) read commands from stdin; keep it open so their startup work gets time to run.
	for (const line of options.stdinLines ?? []) child.stdin?.write(`${line}\n`);
	if (options.stdinOpenMs) setTimeout(() => child.stdin?.end(), options.stdinOpenMs);
	let stdout = "";
	let stderr = "";
	child.stdout?.on("data", (chunk) => {
		stdout += chunk.toString();
	});
	child.stderr?.on("data", (chunk) => {
		stderr += chunk.toString();
	});
	const timer = setTimeout(stop, options.timeoutMs ?? 60_000);
	const code = await new Promise<number | null>((resolvePromise, reject) => {
		child.on("error", reject);
		child.on("close", resolvePromise);
	});
	clearTimeout(timer);
	const network = readFileSync(netLog, "utf8").split("\n").filter(Boolean);
	return { stdout, stderr, code, network };
}

function shellQuote(value: string): string {
	return `'${value.replace(/'/g, "'\\''")}'`;
}

export function hasScriptCommand(): boolean {
	return (
		process.platform !== "win32" &&
		spawnSync("/bin/sh", ["-c", "command -v script"], { stdio: "ignore" }).status === 0
	);
}

/** Network log lines that are not this computer. */
export function outsideConnections(network: string[]): string[] {
	const local = /^(connect|dns) (127\.0\.0\.1|localhost|::1|\[::1\]|pipe:)/;
	return network.filter((line) => !local.test(line));
}

// --- Fake OpenAI-compatible model ------------------------------------------------------------

export type FakeTurn = { text: string } | { toolCall: { name: string; arguments: Record<string, unknown> } };

export interface FakeModel {
	baseUrl: string;
	/** Parsed JSON bodies of every chat request, in order. */
	requests: Array<{ messages: Array<{ role: string; content: unknown }>; tools?: unknown[] }>;
	close(): Promise<void>;
}

/**
 * Answers each chat request with the next scripted turn; after the script it answers "done". `onRequest` runs
 * when a request arrives (numbered from 1), before the answer, so a test can change files during a run.
 */
export async function startFakeModel(
	turns: FakeTurn[],
	options: { onRequest?: (index: number) => void } = {},
): Promise<FakeModel> {
	const queue = [...turns];
	const requests: FakeModel["requests"] = [];
	const server: Server = createServer((req, res) => {
		let body = "";
		req.on("data", (chunk) => {
			body += chunk;
		});
		req.on("end", () => {
			if (!req.url?.endsWith("/chat/completions")) {
				res.writeHead(404).end();
				return;
			}
			requests.push(JSON.parse(body));
			options.onRequest?.(requests.length);
			const turn = queue.shift() ?? { text: "done" };
			const base = { id: `c${requests.length}`, object: "chat.completion.chunk", created: 1, model: "fake-model" };
			const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
			res.writeHead(200, { "content-type": "text/event-stream" });
			if ("text" in turn) {
				send({
					...base,
					choices: [{ index: 0, delta: { role: "assistant", content: turn.text }, finish_reason: null }],
				});
				send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
			} else {
				const call = {
					index: 0,
					id: `call_${requests.length}`,
					type: "function",
					function: { name: turn.toolCall.name, arguments: JSON.stringify(turn.toolCall.arguments) },
				};
				send({
					...base,
					choices: [{ index: 0, delta: { role: "assistant", tool_calls: [call] }, finish_reason: null }],
				});
				send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
			}
			send({ ...base, choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } });
			res.end("data: [DONE]\n\n");
		});
	});
	await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
	const { port } = server.address() as AddressInfo;
	return {
		baseUrl: `http://127.0.0.1:${port}/v1`,
		requests,
		close: () => new Promise((resolvePromise) => server.close(() => resolvePromise())),
	};
}

/** Text of every tool result message the CLI sent back to the model. */
export function toolResultTexts(model: FakeModel): string[] {
	return model.requests.flatMap((request) =>
		request.messages
			.filter((message) => message.role === "tool")
			.map((message) => (typeof message.content === "string" ? message.content : JSON.stringify(message.content))),
	);
}
