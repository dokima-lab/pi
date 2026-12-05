/**
 * Dokima week 2, end to end: the `dokima` command with a fake model. The model adds raw files; a session start
 * explains moved, renamed, changed and missing files in plain words (stderr in print mode) and tells the model;
 * the user fixes them with /raw; files the model read are checked again after its run.
 */

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addRawFiles } from "../../src/dokima/workspace/add.ts";
import { readManifest } from "../../src/dokima/workspace/manifest.ts";
import {
	createTestHome,
	type FakeModel,
	type FakeTurn,
	outsideConnections,
	runDokima,
	startFakeModel,
	stubSearchTools,
	type TestHome,
	toolResultTexts,
	writeFakeProvider,
} from "./helpers.ts";

let testHome: TestHome;
let data: string;
let model: FakeModel | undefined;

beforeEach(() => {
	testHome = createTestHome();
	data = join(testHome.root, "data");
	mkdirSync(data);
});

afterEach(async () => {
	await model?.close();
	model = undefined;
	testHome.cleanup();
});

function write(path: string, text: string): string {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, text);
	return path;
}

function snapshot(folder: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const name of readdirSync(folder, { recursive: true }) as string[]) {
		const path = join(folder, name);
		const info = statSync(path);
		if (info.isFile()) out[name] = `${createHash("sha256").update(readFileSync(path)).digest("hex")} ${info.mtimeMs}`;
	}
	return out;
}

async function run(prompt: string, turns: FakeTurn[] = [], onRequest?: (index: number) => void) {
	await model?.close();
	model = await startFakeModel(turns, { onRequest });
	writeFakeProvider(testHome, model.baseUrl);
	stubSearchTools(testHome);
	return runDokima(testHome, ["--provider", "fakelab", "--model", "fake-model", "-p", prompt]);
}

/** Everything the CLI sent to the model, as one string. */
function sentToModel(): string {
	return JSON.stringify(model?.requests.map((request) => request.messages));
}

async function listFiles(paths: string[]): Promise<void> {
	const outcome = await addRawFiles(paths, testHome.project);
	if ("kind" in outcome) throw new Error(outcome.kind);
}

describe("raw data files, end to end", () => {
	it("lets the model add files, records them in raw.json, and leaves the files untouched", async () => {
		write(join(data, "a.csv"), "force,extension\n1,2\n");
		write(join(data, "b.csv"), "force,extension\n3,4\n");
		const before = snapshot(data);
		const result = await run("add my data", [
			{ toolCall: { name: "add_raw_files", arguments: { paths: ["../data"] } } },
			{ text: "added" },
		]);
		expect(result.code).toBe(0);
		expect(toolResultTexts(model!).join("\n")).toContain("Added 2 raw data files");
		expect(readManifest(testHome.project)!.files.map((entry) => entry.id)).toEqual(["R1", "R2"]);
		expect(snapshot(data)).toEqual(before);
		expect(outsideConnections(result.network)).toEqual([]);
	});

	it("explains moved, renamed, changed and missing files at start, and tells the model", async () => {
		const moved = write(join(data, "run1", "s1.csv"), "specimen 1");
		const renamed = write(join(data, "run1", "s2.csv"), "specimen 2");
		const changed = write(join(data, "run1", "s3.csv"), "specimen 3");
		const missing = write(join(data, "run1", "s4.csv"), "specimen 4");
		await listFiles([moved, renamed, changed, missing]);
		mkdirSync(join(data, "run2"));
		renameSync(moved, join(data, "run2", "s1.csv"));
		renameSync(renamed, join(data, "run1", "s2-final.csv"));
		writeFileSync(changed, "specimen 3, edited");
		rmSync(missing);

		const result = await run("go", [{ text: "MODEL-ANSWER" }]);
		expect(result.code).toBe(0);
		expect(result.stdout.trim()).toBe("MODEL-ANSWER");
		expect(result.stderr).toContain(`R1 (${moved}) is missing`);
		expect(result.stderr).toContain(`type /raw relink R1 "${join(data, "run2", "s1.csv")}"`);
		expect(result.stderr).toContain(`type /raw relink R2 "${join(data, "run1", "s2-final.csv")}"`);
		expect(result.stderr).toContain(`R3 (${changed}) has changed since it was added`);
		expect(result.stderr).toContain("/raw accept R3");
		expect(result.stderr).toContain(`R4 (${missing}) is missing`);
		expect(result.stderr).toContain("/raw locate R4");
		const sent = sentToModel();
		expect(sent).toContain("Dokima checked this project's raw data files");
		expect(sent).toContain("R3");
		// Nothing was relinked without the user.
		expect(readManifest(testHome.project)!.files[0].path).toBe(moved);
	});

	it("lets the user relink and accept with /raw, after which a start is quiet", async () => {
		const moved = write(join(data, "run1", "s1.csv"), "specimen 1");
		const changed = write(join(data, "run1", "s2.csv"), "specimen 2");
		await listFiles([moved, changed]);
		mkdirSync(join(data, "run2"));
		const newPlace = join(data, "run2", "s1.csv");
		renameSync(moved, newPlace);
		writeFileSync(changed, "specimen 2, edited");
		const before = snapshot(data);

		const relink = await run(`/raw relink R1 "${newPlace}"`);
		expect(relink.code).toBe(0);
		expect(relink.stderr).toContain(`R1 now points to ${newPlace}`);
		const accept = await run("/raw accept R2");
		expect(accept.stderr).toContain("R2");
		expect(accept.stderr).toContain("now has its new fingerprint");

		expect(snapshot(data)).toEqual(before);
		const [r1, r2] = readManifest(testHome.project)!.files;
		expect(r1.previous_paths).toEqual([moved]);
		expect(r2.previous_fingerprints).toHaveLength(1);

		const quiet = await run("go", [{ text: "ok" }]);
		expect(quiet.stderr).not.toMatch(/missing|has changed/);
		expect(sentToModel()).not.toContain("Dokima checked this project's raw data files");
	});

	it("checks files the model read again after its run", async () => {
		const path = write(join(data, "a.csv"), "1,2,3\n");
		await listFiles([path]);
		const result = await run(
			"look at R1",
			[{ toolCall: { name: "read", arguments: { path } } }, { text: "read it" }],
			(index) => {
				// Another program changes the file while the model is working.
				if (index === 2) writeFileSync(path, "1,2,4\n");
			},
		);
		expect(result.code).toBe(0);
		expect(result.stderr).toContain(`R1 (${path}) has changed since it was added`);
	});

	it("also checks files inside a folder the model listed", async () => {
		const path = write(join(data, "run1", "a.csv"), "1,2,3\n");
		await listFiles([path]);
		const result = await run(
			"what is in run1?",
			[{ toolCall: { name: "ls", arguments: { path: join(data, "run1") } } }, { text: "listed" }],
			(index) => {
				if (index === 2) writeFileSync(path, "1,2,4\n");
			},
		);
		expect(result.stderr).toContain(`R1 (${path}) has changed since it was added`);
	});

	it("keeps both changes when two Dokima processes add files at the same time", async () => {
		write(join(data, "a.csv"), "a");
		write(join(data, "b.csv"), "b");
		model = await startFakeModel([]);
		writeFakeProvider(testHome, model.baseUrl);
		stubSearchTools(testHome);
		const args = ["--provider", "fakelab", "--model", "fake-model", "-p"];
		const [first, second] = await Promise.all([
			runDokima(testHome, [...args, "/raw add ../data/a.csv"]),
			runDokima(testHome, [...args, "/raw add ../data/b.csv"]),
		]);
		expect([first.code, second.code]).toEqual([0, 0]);
		const files = readManifest(testHome.project)!.files;
		expect(files.map((entry) => entry.path_relative).sort()).toEqual(["../data/a.csv", "../data/b.csv"]);
		expect(new Set(files.map((entry) => entry.id)).size).toBe(2);
	});
});
