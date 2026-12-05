/**
 * Dokima week 1, against a fake OpenAI-compatible model: the round trip works, Dokima's system prompt
 * is sent, read-only tools work, and every other tool is refused even when switched on.
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createTestHome,
	type FakeModel,
	type FakeTurn,
	outsideConnections,
	runDokima,
	startFakeModel,
	stubSearchTools,
	systemHas,
	type TestHome,
	toolResultTexts,
	writeFakeProvider,
} from "./helpers.ts";

const REFUSAL = "Dokima can only read files until the safety sandbox is ready";

let testHome: TestHome;
let model: FakeModel | undefined;

beforeEach(() => {
	testHome = createTestHome();
});

afterEach(async () => {
	await model?.close();
	model = undefined;
	testHome.cleanup();
});

async function runWithModel(turns: FakeTurn[], extraArgs: string[] = [], stub = true) {
	model = await startFakeModel(turns);
	writeFakeProvider(testHome, model.baseUrl);
	if (stub) stubSearchTools(testHome);
	return runDokima(testHome, ["--provider", "fakelab", "--model", "fake-model", ...extraArgs, "-p", "go"]);
}

describe("model round trip", () => {
	it("prints the model's answer, with no real API key", async () => {
		const result = await runWithModel([{ text: "FAKE-ANSWER-42" }]);
		expect(result.code).toBe(0);
		expect(result.stdout).toContain("FAKE-ANSWER-42");
	});

	it("sends Dokima's system prompt and only the read-only tools plus add_raw_files by default", async () => {
		await runWithModel([{ text: "ok" }]);
		const first = model!.requests[0];
		const system = first.messages.find((message) => message.role === "system" || message.role === "developer");
		expect(JSON.stringify(system?.content)).toContain("You are Dokima");
		const toolNames = (first.tools ?? []).map((tool) => (tool as { function: { name: string } }).function.name);
		expect(toolNames.sort()).toEqual(["add_raw_files", "find", "grep", "ls", "read"]);
	});
});

describe("writes are refused", () => {
	const cases: Array<{ label: string; tools: string; turn: FakeTurn; extra?: string[] }> = [
		{
			label: "write, switched on with --tools",
			tools: "read,write",
			turn: { toolCall: { name: "write", arguments: { path: "made-by-model.txt", content: "x" } } },
		},
		{
			label: "bash, switched on with --tools",
			tools: "read,bash",
			turn: { toolCall: { name: "bash", arguments: { command: "echo x > made-by-model.txt" } } },
		},
		{
			label: "codemode (scripts could call write)",
			tools: "read,codemode",
			turn: {
				toolCall: {
					name: "codemode",
					arguments: { code: 'await tools.write({ path: "made-by-model.txt", content: "x" });' },
				},
			},
		},
		{
			label: "a writing tool from another extension (-e)",
			tools: "read,save_note",
			extra: ["-e", resolve(__dirname, "fixtures/writer-extension.ts")],
			turn: { toolCall: { name: "save_note", arguments: { path: "made-by-model.txt", text: "x" } } },
		},
		{
			label: "write, with --no-extensions",
			tools: "read,write",
			extra: ["--no-extensions"],
			turn: { toolCall: { name: "write", arguments: { path: "made-by-model.txt", content: "x" } } },
		},
	];

	for (const testCase of cases) {
		it(`refuses ${testCase.label}`, async () => {
			const result = await runWithModel(
				[testCase.turn, { text: "understood" }],
				["--tools", testCase.tools, ...(testCase.extra ?? [])],
			);
			expect(result.code).toBe(0);
			expect(toolResultTexts(model!).join("\n")).toContain(REFUSAL);
			expect(existsSync(join(testHome.project, "made-by-model.txt"))).toBe(false);
		});
	}
});

describe("pi's RPC entry point", () => {
	it("goes through Dokima too: bash is refused and nothing reaches pi's servers", async () => {
		model = await startFakeModel([
			{ toolCall: { name: "bash", arguments: { command: "echo x > made-by-model.txt" } } },
			{ text: "understood" },
		]);
		writeFakeProvider(testHome, model.baseUrl);
		stubSearchTools(testHome);
		const result = await runDokima(
			testHome,
			["--provider", "fakelab", "--model", "fake-model", "--tools", "read,bash"],
			{
				entry: "rpc-entry",
				stdinLines: [JSON.stringify({ id: "p1", type: "prompt", message: "go" })],
				stdinOpenMs: 6000,
			},
		);
		expect(toolResultTexts(model).join("\n")).toContain(REFUSAL);
		expect(existsSync(join(testHome.project, "made-by-model.txt"))).toBe(false);
		expect(outsideConnections(result.network)).toEqual([]);
	});
});

describe("read-only tools work", () => {
	// CI installs ripgrep and fd and sets DOKIMA_REQUIRE_SEARCH_TOOLS=1, so these never skip there.
	const required = process.env.DOKIMA_REQUIRE_SEARCH_TOOLS === "1";
	const haveTools = systemHas("rg") && systemHas("fd");

	it.skipIf(!required && !haveTools)("grep and find find a file's contents and name", async () => {
		mkdirSync(join(testHome.project, "raw"), { recursive: true });
		writeFileSync(join(testHome.project, "raw", "specimen-a.csv"), "strain,stress\nNEEDLE-7,1\n");
		await runWithModel(
			[
				{ toolCall: { name: "grep", arguments: { pattern: "NEEDLE-7", path: "." } } },
				{ toolCall: { name: "find", arguments: { pattern: "*.csv" } } },
				{ text: "done" },
			],
			[],
			false,
		);
		const results = toolResultTexts(model!);
		expect(results[0]).toContain("specimen-a.csv");
		expect(results[1]).toContain("specimen-a.csv");
		expect(results.join("\n")).not.toContain(REFUSAL);
	});

	it("read returns the file's contents", async () => {
		writeFileSync(join(testHome.project, "notes.txt"), "READ-ME-123\n");
		await runWithModel([{ toolCall: { name: "read", arguments: { path: "notes.txt" } } }, { text: "done" }]);
		expect(toolResultTexts(model!)[0]).toContain("READ-ME-123");
	});
});
