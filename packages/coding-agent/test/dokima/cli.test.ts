/**
 * Dokima week 1: the fork launches as Dokima, keeps its settings in .dokima, answers `update` without
 * the network, and makes no outside requests on startup.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createTestHome,
	hasScriptCommand,
	outsideConnections,
	runDokima,
	startFakeModel,
	stubSearchTools,
	type TestHome,
	writeFakeProvider,
} from "./helpers.ts";

let testHome: TestHome;

beforeEach(() => {
	testHome = createTestHome();
});

afterEach(() => {
	testHome.cleanup();
});

describe("dokima command line", () => {
	it("prints Dokima's version with pi's version beside it", async () => {
		const result = await runDokima(testHome, ["--version"]);
		expect(result.code).toBe(0);
		expect(result.stdout.trim()).toMatch(/^dokima \d+\.\d+\.\d+(-dev)? \(pi \d+\.\d+\.\d+\)$/);
	});

	it("shows help under the name dokima", async () => {
		const result = await runDokima(testHome, ["--help"]);
		expect(result.code).toBe(0);
		expect(result.stdout).toContain("dokima [options]");
		expect(result.stdout).toContain("assistant for lab instrument data");
		expect(result.stdout).not.toContain("coding assistant");
		expect(result.stdout).not.toMatch(/^\s*pi \[options\]/m);
	});

	it("answers `update` in plain words, without downloading anything", async () => {
		const result = await runDokima(testHome, ["update"]);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("Dokima does not update itself yet");
		expect(outsideConnections(result.network)).toEqual([]);
	});

	it("keeps settings in .dokima and never creates a .pi folder", async () => {
		const model = await startFakeModel([{ text: "hello" }]);
		try {
			writeFakeProvider(testHome, model.baseUrl);
			stubSearchTools(testHome);
			const result = await runDokima(testHome, ["--provider", "fakelab", "--model", "fake-model", "-p", "hi"]);
			expect(result.code).toBe(0);
			expect(existsSync(testHome.agentDir)).toBe(true);
			expect(existsSync(join(testHome.home, ".pi"))).toBe(false);
			expect(existsSync(join(testHome.project, ".pi"))).toBe(false);
		} finally {
			await model.close();
		}
	});
});

describe("no traffic to pi's servers", () => {
	it("makes no outside connection for --help", async () => {
		const result = await runDokima(testHome, ["--help"]);
		expect(result.code).toBe(0);
		expect(outsideConnections(result.network)).toEqual([]);
	});

	it("talks only to the configured model on a normal run, and stores no tracking id", async () => {
		const model = await startFakeModel([{ text: "hello" }]);
		try {
			writeFakeProvider(testHome, model.baseUrl);
			stubSearchTools(testHome);
			const result = await runDokima(testHome, ["--provider", "fakelab", "--model", "fake-model", "-p", "hi"]);
			expect(result.code).toBe(0);
			// The logger is live: it saw the connection to the fake model.
			expect(result.network.some((line) => line.startsWith("connect 127.0.0.1:"))).toBe(true);
			expect(outsideConnections(result.network)).toEqual([]);
			for (const file of readdirSync(testHome.agentDir)) {
				if (!file.endsWith(".json")) continue;
				expect(readFileSync(join(testHome.agentDir, file), "utf8")).not.toContain("trackingId");
			}
		} finally {
			await model.close();
		}
	});

	// Interactive mode is where pi checks pi.dev for a new version; it needs a terminal.
	it.skipIf(!hasScriptCommand())("makes no outside connection in interactive mode", { timeout: 40_000 }, async () => {
		writeFakeProvider(testHome, "http://127.0.0.1:9/v1");
		stubSearchTools(testHome);
		const result = await runDokima(testHome, ["--provider", "fakelab", "--model", "fake-model"], {
			terminal: true,
			timeoutMs: 8000,
		});
		// The process really ran: Dokima's window title reached the terminal.
		expect(result.stdout).toContain("dokima");
		expect(outsideConnections(result.network)).toEqual([]);
	});

	it("makes no outside connection in rpc mode", async () => {
		const model = await startFakeModel([]);
		try {
			writeFakeProvider(testHome, model.baseUrl);
			stubSearchTools(testHome);
			const result = await runDokima(testHome, ["--provider", "fakelab", "--model", "fake-model", "--mode", "rpc"], {
				stdinLines: [JSON.stringify({ id: "s1", type: "get_state" })],
				stdinOpenMs: 3000,
			});
			// RPC mode really started: it answered the command.
			expect(result.stdout).toContain('"command":"get_state"');
			expect(outsideConnections(result.network)).toEqual([]);
		} finally {
			await model.close();
		}
	});
});
