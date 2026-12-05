/**
 * Dokima: pi's hosted provider (Radius) talks to pi's servers, so Dokima does not offer it in the model
 * list or /login (both are built from the model runtime's providers). Other built-in providers stay.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ModelRuntime } from "../../src/core/model-runtime.ts";

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("model providers", () => {
	it("leaves out Radius and keeps the other built-in providers", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dokima-providers-"));
		dirs.push(dir);
		const runtime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null });
		const ids = runtime.getProviders().map((provider) => provider.id);
		expect(ids).not.toContain("radius");
		expect(ids).toContain("openai");
		expect(ids).toContain("openrouter");
	});
});
