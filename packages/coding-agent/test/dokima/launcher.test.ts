/**
 * Dokima week 1: the launcher switches on offline mode and adds Dokima's extension before pi's main()
 * runs. Offline mode is what stops pi's version check and model catalogue calls to pi.dev; interactive
 * mode makes those calls, and it needs a real terminal, so this is checked here at the hand-over to main().
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: Array<{ args: string[]; offline: string | undefined; extensions: string[] }> = [];

vi.mock("../../src/main.ts", () => ({
	main: vi.fn(async (args: string[], options?: { extensionFactories?: Array<{ name?: string }> }) => {
		calls.push({
			args,
			offline: process.env.PI_OFFLINE,
			extensions: (options?.extensionFactories ?? []).map((extension) => extension.name ?? "?"),
		});
	}),
}));

vi.mock("../../src/utils/tools-manager.ts", () => ({
	ensureTool: vi.fn(async () => "/fake/bin/tool"),
}));

const { startDokima } = await import("../../src/dokima/launcher.ts");
const { ensureTool } = await import("../../src/utils/tools-manager.ts");

beforeEach(() => {
	calls.length = 0;
	vi.stubEnv("PI_OFFLINE", undefined);
	// The launcher reads settings before fetching tools; never let it look at the real ~/.dokima.
	vi.stubEnv("DOKIMA_CODING_AGENT_DIR", mkdtempSync(join(tmpdir(), "dokima-launcher-")));
	vi.mocked(ensureTool).mockClear();
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("dokima launcher", () => {
	it("switches on offline mode and adds Dokima's extension before pi starts", async () => {
		await startDokima(["-p", "hello"]);
		expect(calls).toEqual([{ args: ["-p", "hello"], offline: "1", extensions: ["dokima"] }]);
	});

	it("finds or fetches ripgrep and fd before a session, while still online", async () => {
		await startDokima(["-p", "hello"]);
		expect(vi.mocked(ensureTool).mock.calls.map((call) => call[0])).toEqual(["rg", "fd"]);
	});

	it("does not fetch tools for help, subcommands, or when the user asked for offline mode", async () => {
		await startDokima(["--help"]);
		await startDokima(["config"]);
		await startDokima(["--offline", "-p", "hi"]);
		expect(ensureTool).not.toHaveBeenCalled();
		expect(calls.every((call) => call.offline === "1")).toBe(true);
	});

	it("answers --version and update itself, without starting pi", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			await startDokima(["--version"]);
			await startDokima(["update"]);
			expect(calls).toEqual([]);
			expect(log.mock.calls[0][0]).toMatch(/^dokima .+ \(pi .+\)$/);
			expect(error.mock.calls[0][0]).toContain("Dokima does not update itself yet");
		} finally {
			log.mockRestore();
			error.mockRestore();
			process.exitCode = undefined;
		}
	});
});
