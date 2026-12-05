/**
 * Dokima week 2: the project's raw data files. Fingerprints, raw.json, adding, checking, finding moved files,
 * relinking and accepting. Raw files are only read: tests that don't change them on purpose prove it with a
 * snapshot (fingerprint and modification time) before and after.
 */

import { createHash } from "node:crypto";
import {
	appendFileSync,
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, parse } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AddResult, addRawFiles } from "../../src/dokima/workspace/add.ts";
import { checkFile } from "../../src/dokima/workspace/check.ts";
import { friendlyError, splitArgs } from "../../src/dokima/workspace/extension.ts";
import { FileBeingWrittenError, fingerprintFile } from "../../src/dokima/workspace/fingerprint.ts";
import { locateMissing } from "../../src/dokima/workspace/locate.ts";
import { ManifestError, readManifest, updateManifest } from "../../src/dokima/workspace/manifest.ts";
import { acceptEntry, relinkEntry, removeEntry, sameFolderMatches } from "../../src/dokima/workspace/operations.ts";
import {
	findWorkspace,
	isNetworkPath,
	mountTypeFor,
	parseLinuxMountTable,
	parseMacMountTable,
	relativeFromProject,
	samePath,
} from "../../src/dokima/workspace/workspace.ts";

let base: string;
let project: string;
let data: string;

beforeEach(() => {
	base = mkdtempSync(join(tmpdir(), "dokima-ws-"));
	project = join(base, "project");
	data = join(base, "data");
	mkdirSync(project);
	mkdirSync(data);
	// Never let a test treat the real home folder as anything.
	vi.stubEnv("HOME", join(base, "home"));
	vi.stubEnv("USERPROFILE", join(base, "home"));
	mkdirSync(join(base, "home"));
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(base, { recursive: true, force: true });
});

function write(path: string, text: string): string {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, text);
	return path;
}

function sha(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

/** Fingerprint and modification time of every file under a folder. */
function snapshot(folder: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const name of readdirSync(folder, { recursive: true }) as string[]) {
		const path = join(folder, name);
		const info = statSync(path);
		if (info.isFile()) out[name] = `${sha(readFileSync(path, "utf-8"))} ${info.mtimeMs}`;
	}
	return out;
}

async function add(paths: string[], cwd = project): Promise<AddResult> {
	const outcome = await addRawFiles(paths, cwd);
	if ("kind" in outcome) throw new Error(`refused: ${outcome.kind}`);
	return outcome;
}

describe("fingerprints", () => {
	it("are the SHA-256 and size of the file", async () => {
		const path = write(join(data, "a.csv"), "hello\n");
		expect(await fingerprintFile(path)).toEqual({ sha256: sha("hello\n"), sizeBytes: 6 });
	});

	it("are thrown away when the file changes while it is read (an instrument still exporting)", async () => {
		const path = write(join(data, "growing.csv"), "x".repeat(3 * 1024 * 1024));
		let appended = false;
		await expect(
			fingerprintFile(path, {
				onProgress: () => {
					if (!appended) appendFileSync(path, "more rows\n");
					appended = true;
				},
			}),
		).rejects.toBeInstanceOf(FileBeingWrittenError);
	});

	it("catch a change that keeps the size and the modification time (no cache is trusted)", async () => {
		const path = write(join(data, "a.csv"), "1,2,3\n");
		await add([path]);
		const [entry] = readManifest(project)!.files;
		const before = statSync(path);
		writeFileSync(path, "1,2,4\n");
		utimesSync(path, before.atime, before.mtime);
		expect((await checkFile(entry)).kind).toBe("changed");
	});
});

describe("adding raw files", () => {
	it("starts a project in the current folder and records place and fingerprint, without changing the file", async () => {
		const path = write(join(data, "batch3.csv"), "force,extension\n1,2\n");
		const before = snapshot(data);
		const result = await add(["../data/batch3.csv"]);
		expect(result.created).toBe(true);
		expect(existsSync(join(project, "raw.json"))).toBe(true);
		expect(existsSync(join(project, "workflows"))).toBe(true);
		expect(existsSync(join(project, ".dokima"))).toBe(true);
		const manifest = readManifest(project)!;
		expect(manifest.files).toHaveLength(1);
		const [entry] = manifest.files;
		expect(entry.id).toBe("R1");
		expect(samePath(entry.path, path)).toBe(true);
		expect(entry.path_relative).toBe("../data/batch3.csv");
		expect(entry.sha256).toBe(sha("force,extension\n1,2\n"));
		expect(entry.size_bytes).toBe(20);
		expect(snapshot(data)).toEqual(before);
		// Only Dokima's own files were created; no temporary files are left behind.
		expect(readdirSync(project).sort()).toEqual([".dokima", "raw.json", "workflows"]);
		expect(readdirSync(join(project, ".dokima"))).toEqual([]);
	});

	it("adds the files of a folder, skipping hidden files and Dokima's own files", async () => {
		write(join(data, "a.csv"), "a");
		write(join(data, "sub", "b.csv"), "b");
		write(join(data, ".hidden.csv"), "h");
		// The project sits inside the data folder: raw.json, workflows/ and .dokima/ are never raw data.
		const result = await add(["."], data);
		expect(result.added.map((entry) => entry.path_relative).sort()).toEqual(["a.csv", "sub/b.csv"]);
		write(join(data, "workflows", "w1", "result.csv"), "r");
		const again = await add(["."], data);
		expect(again.added).toEqual([]);
		expect(again.alreadyListed.map((entry) => entry.id).sort()).toEqual(["R1", "R2"]);
	});

	it("reports a listed file whose content changed, and notes the same content under a second path", async () => {
		const a = write(join(data, "a.csv"), "a");
		await add([a]);
		const copy = write(join(data, "copy.csv"), "a");
		writeFileSync(a, "A");
		const result = await add([a, copy]);
		expect(result.changed.map((entry) => entry.id)).toEqual(["R1"]);
		expect(result.sameContent.map((item) => [item.entry.id, item.sameAs.id])).toEqual([["R2", "R1"]]);
	});

	it("never reuses an id, even after a file is taken off the list", async () => {
		await add([write(join(data, "a.csv"), "a"), write(join(data, "b.csv"), "b")]);
		await removeEntry(project, "R2");
		await add([write(join(data, "c.csv"), "c")]);
		expect(readManifest(project)!.files.map((entry) => entry.id)).toEqual(["R1", "R3"]);
	});

	it("refuses to make the home folder or the top of a drive a project, and writes nothing", async () => {
		const home = join(base, "home");
		write(join(home, "a.csv"), "a");
		expect(await addRawFiles(["a.csv"], home)).toMatchObject({ kind: "refused", reason: "home" });
		expect(existsSync(join(home, "raw.json"))).toBe(false);
		const root = parse(base).root;
		expect(await addRawFiles([join(data, "x.csv")], root)).toMatchObject({ kind: "refused", reason: "root" });
	});

	it("refuses more than 1,000 files at once, and writes nothing", async () => {
		for (let i = 0; i <= 1000; i++) write(join(data, `f${i}.csv`), String(i));
		expect(await addRawFiles([data], project)).toMatchObject({ kind: "too_many" });
		expect(existsSync(join(project, "raw.json"))).toBe(false);
	});

	it("does not create a project when nothing could be added", async () => {
		const result = await add(["does-not-exist.csv"]);
		expect(result.skipped).toEqual([expect.objectContaining({ reason: "not_found" })]);
		expect(existsSync(join(project, "raw.json"))).toBe(false);
	});

	it.skipIf(process.platform === "win32")("skips links inside folders, so a link loop cannot hang it", async () => {
		write(join(data, "a.csv"), "a");
		symlinkSync(data, join(data, "loop"));
		const result = await add([data]);
		expect(result.added).toHaveLength(1);
		expect(result.skipped).toEqual([expect.objectContaining({ reason: "link_in_folder" })]);
	});

	it("keeps every change when several adds run at the same time", async () => {
		const paths = Array.from({ length: 12 }, (_, i) => write(join(data, `p${i}.csv`), `p${i}`));
		await Promise.all(paths.map((path) => addRawFiles([path], project)));
		const manifest = readManifest(project)!;
		expect(manifest.files).toHaveLength(12);
		expect(new Set(manifest.files.map((entry) => entry.id)).size).toBe(12);
	});
});

describe("raw.json", () => {
	it("lets only one change at a time read and write it (the lock)", async () => {
		const order: string[] = [];
		let releaseFirst: () => void = () => {};
		const firstHolds = new Promise<void>((resolvePromise) => {
			releaseFirst = resolvePromise;
		});
		let firstInside: () => void = () => {};
		const firstHasLock = new Promise<void>((resolvePromise) => {
			firstInside = resolvePromise;
		});
		const first = updateManifest(project, async (manifest) => {
			order.push("first read");
			firstInside();
			await firstHolds;
			return { manifest: { ...manifest, next_id: manifest.next_id + 1 }, result: undefined };
		});
		await firstHasLock;
		const second = updateManifest(project, (manifest) => {
			order.push(`second read next_id=${manifest.next_id}`);
			return { manifest: { ...manifest, next_id: manifest.next_id + 1 }, result: undefined };
		});
		await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
		releaseFirst();
		await Promise.all([first, second]);
		expect(order).toEqual(["first read", "second read next_id=2"]);
		expect(readManifest(project)!.next_id).toBe(3);
	});

	it("explains a broken or newer list instead of overwriting it", async () => {
		writeFileSync(join(project, "raw.json"), "{ not json");
		expect(() => readManifest(project)).toThrow(ManifestError);
		await expect(add([write(join(data, "a.csv"), "a")])).rejects.toThrow(ManifestError);
		expect(readFileSync(join(project, "raw.json"), "utf-8")).toBe("{ not json");
		writeFileSync(join(project, "raw.json"), JSON.stringify({ manifest_version: 2, next_id: 1, files: [] }));
		expect(() => readManifest(project)).toThrow(expect.objectContaining({ reason: "newer" }));
	});

	it("is found from a subfolder of the project, but never in the home folder", async () => {
		await add([write(join(data, "a.csv"), "a")]);
		mkdirSync(join(project, "notes", "deep"), { recursive: true });
		expect(samePath(findWorkspace(join(project, "notes", "deep"))!, project)).toBe(true);
		const home = join(base, "home");
		writeFileSync(join(home, "raw.json"), "{}");
		mkdirSync(join(home, "x"));
		expect(findWorkspace(join(home, "x"), home)).toBeUndefined();
	});
});

describe("another program's raw.json, and folders Dokima cannot write to", () => {
	it("passes over a raw.json that is not Dokima's, and never creates anything next to it", async () => {
		// An instrument export folder that happens to contain a file named raw.json.
		const exportFolder = join(base, "instrument-export");
		write(join(exportFolder, "raw.json"), JSON.stringify({ channels: ["force", "extension"] }));
		const analysis = join(exportFolder, "analysis");
		mkdirSync(analysis);
		expect(findWorkspace(analysis)).toBeUndefined();
		// Adding from the analysis folder makes the analysis folder the project.
		const result = await add([write(join(exportFolder, "a.csv"), "a")], analysis);
		expect(samePath(result.root, analysis)).toBe(true);
		expect(existsSync(join(exportFolder, ".dokima"))).toBe(false);
		// Adding in the export folder itself is refused with a plain message, and nothing is created there.
		const error = await addRawFiles(["a.csv"], exportFolder).catch((caught: unknown) => caught);
		expect(error).toMatchObject({ reason: "foreign" });
		expect(friendlyError(error, exportFolder)).toContain("is not Dokima's list of raw data files");
		expect(existsSync(join(exportFolder, ".dokima"))).toBe(false);
	});

	it.skipIf(process.platform === "win32" || userInfo().uid === 0)(
		"explains a folder it cannot write to in plain words",
		async () => {
			const locked = join(base, "locked");
			mkdirSync(locked);
			write(join(data, "a.csv"), "a");
			chmodSync(locked, 0o555);
			try {
				const error = await addRawFiles([join(data, "a.csv")], locked).catch((caught: unknown) => caught);
				const text = friendlyError(error, locked);
				expect(text).toContain("it is not allowed to write there");
				expect(text).toContain("Next step");
				expect(text).not.toMatch(/EACCES|mkdir/);
			} finally {
				chmodSync(locked, 0o755);
			}
		},
	);

	it("turns unexpected errors into a plain message too", () => {
		expect(friendlyError(Object.assign(new Error("x"), { code: "ENOSPC" }), project)).toContain("disk is full");
		expect(friendlyError(new Error("boom"), project)).toContain("Your raw data files were not changed");
	});

	it.skipIf(process.platform !== "win32")("records no relative path for a file on another drive", () => {
		expect(relativeFromProject("D:\\data\\a.csv", "C:\\projects\\p")).toBeNull();
	});
});

describe("checking and finding moved files", () => {
	it("tells unchanged, changed and missing files apart", async () => {
		const ok = write(join(data, "ok.csv"), "ok");
		const changed = write(join(data, "changed.csv"), "old");
		const missing = write(join(data, "missing.csv"), "gone");
		await add([ok, changed, missing]);
		writeFileSync(changed, "new");
		rmSync(missing);
		const kinds = await Promise.all(readManifest(project)!.files.map(async (entry) => (await checkFile(entry)).kind));
		expect(kinds).toEqual(["ok", "changed", "missing"]);
	});

	it("finds a file moved to a nearby folder or renamed, only by identical content", async () => {
		const moved = write(join(data, "run1", "s1.csv"), "specimen 1");
		const renamed = write(join(data, "run1", "s2.csv"), "specimen 2");
		await add([moved, renamed]);
		const [one, two] = readManifest(project)!.files;
		renameSync(moved, write(join(data, "run2", "keep.txt"), "x").replace("keep.txt", "s1.csv"));
		renameSync(renamed, join(data, "run1", "specimen-2.csv"));
		write(join(data, "run1", "decoy.csv"), "specimen 3"); // same size, different content
		const before = snapshot(data);
		expect((await locateMissing(one, { root: project })).candidates).toEqual([join(data, "run2", "s1.csv")]);
		expect((await locateMissing(two, { root: project })).candidates).toEqual([join(data, "run1", "specimen-2.csv")]);
		expect(snapshot(data)).toEqual(before);
	});

	it("finds the files when the project and its data moved together", async () => {
		// Two folders deep, so the nearby search stays inside this test's folder.
		await add([write(join(data, "x", "y", "a.csv"), "aaa")]);
		const [entry] = readManifest(project)!.files;
		const moved = join(base, "moved");
		mkdirSync(moved);
		renameSync(project, join(moved, "project"));
		renameSync(data, join(moved, "data"));
		const before = snapshot(join(moved, "data"));
		const found = await locateMissing(entry, { root: join(moved, "project") });
		expect(found.candidates).toEqual([join(moved, "data", "x", "y", "a.csv")]);
		expect(snapshot(join(moved, "data"))).toEqual(before);
	});

	it("returns every identical copy, so the user can choose", async () => {
		const path = write(join(data, "a", "x.csv"), "same");
		await add([path]);
		const [entry] = readManifest(project)!.files;
		rmSync(path);
		write(join(data, "b", "x.csv"), "same");
		write(join(data, "c", "x-backup.csv"), "same");
		const found = await locateMissing(entry, { root: project });
		expect(found.candidates.sort()).toEqual([join(data, "b", "x.csv"), join(data, "c", "x-backup.csv")]);
	});

	it("stops at its limit and says so", async () => {
		const path = write(join(data, "x", "y", "x.csv"), "needle");
		await add([path]);
		const [entry] = readManifest(project)!.files;
		rmSync(path);
		for (let i = 0; i < 30; i++) write(join(data, "x", "y", `f${i}.csv`), `hay${i}`);
		const found = await locateMissing(entry, { root: project, maxEntries: 10 });
		expect(found.limitHit).toBe(true);
	});

	it("searches a folder the user names", async () => {
		// The automatic search covers the file's folder, its parent and grandparent (data/a/b, data/a, data).
		const path = write(join(data, "a", "b", "x.csv"), "far away");
		await add([path]);
		const [entry] = readManifest(project)!.files;
		const far = join(base, "elsewhere", "deep");
		mkdirSync(far, { recursive: true });
		renameSync(path, join(far, "renamed.csv"));
		expect((await locateMissing(entry, { root: project })).candidates).toEqual([]);
		const found = await locateMissing(entry, { root: project, folder: join(base, "elsewhere") });
		expect(found.candidates).toEqual([join(far, "renamed.csv")]);
	});

	it.skipIf(process.platform !== "linux")("finds a file whose name changed only in letter case", async () => {
		const folder = join(data, "x", "y");
		const path = write(join(folder, "Batch.csv"), "case");
		await add([path]);
		const [entry] = readManifest(project)!.files;
		renameSync(path, join(folder, "batch.CSV"));
		expect((await locateMissing(entry, { root: project })).candidates).toEqual([join(folder, "batch.CSV")]);
	});

	it.skipIf(process.platform !== "linux")(
		"finds a file whose name changed only in Unicode form (NFC/NFD)",
		async () => {
			const folder = join(data, "x", "y");
			const path = write(join(folder, "Prüfung.csv".normalize("NFC")), "unicode");
			await add([path]);
			const [entry] = readManifest(project)!.files;
			const nfd = join(folder, "Prüfung.csv".normalize("NFD"));
			renameSync(path, nfd);
			expect((await locateMissing(entry, { root: project })).candidates).toEqual([nfd]);
		},
	);
});

describe("relinking and accepting (only on the user's command)", () => {
	it("relinks only to a file with identical content, and keeps the old place", async () => {
		const path = write(join(data, "old", "a.csv"), "content");
		await add([path]);
		const other = write(join(data, "other.csv"), "content!");
		expect((await relinkEntry(project, "R1", other)).kind).toBe("different");
		expect(readManifest(project)!.files[0].path).toBe(path);
		mkdirSync(join(data, "new"));
		renameSync(path, join(data, "new", "a.csv"));
		const before = snapshot(data);
		const outcome = await relinkEntry(project, "r1", join(data, "new", "a.csv"));
		expect(outcome.kind).toBe("relinked");
		expect(snapshot(data)).toEqual(before);
		expect((await relinkEntry(project, "R1", join(data, "new", "a.csv"))).kind).toBe("already_there");
		const [entry] = readManifest(project)!.files;
		expect(entry.path).toBe(join(data, "new", "a.csv"));
		expect(entry.previous_paths).toEqual([path]);
		expect(entry.path_relative).toBe("../data/new/a.csv");
	});

	it("finds the other missing files of the same folder in the new folder", async () => {
		const a = write(join(data, "old", "a.csv"), "a");
		const b = write(join(data, "old", "b.csv"), "b");
		await add([a, b]);
		renameSync(join(data, "old"), join(data, "new"));
		await relinkEntry(project, "R1", join(data, "new", "a.csv"));
		const [moved] = readManifest(project)!.files;
		const others = await sameFolderMatches(project, moved, a);
		expect(others.map((item) => [item.entry.id, item.path])).toEqual([["R2", join(data, "new", "b.csv")]]);
	});

	it("accepts a changed file and keeps its old fingerprint", async () => {
		const path = write(join(data, "a.csv"), "v1");
		await add([path]);
		expect((await acceptEntry(project, "R1")).kind).toBe("not_changed");
		writeFileSync(path, "version 2");
		const before = snapshot(data);
		const outcome = await acceptEntry(project, "R1", new Date("2026-12-07T10:00:00Z"));
		expect(outcome.kind).toBe("accepted");
		expect(snapshot(data)).toEqual(before);
		const [entry] = readManifest(project)!.files;
		expect(entry.sha256).toBe(sha("version 2"));
		expect(entry.previous_fingerprints).toEqual([
			{ sha256: sha("v1"), size_bytes: 2, accepted_at: "2026-12-07T10:00:00.000Z" },
		]);
		rmSync(path);
		expect((await acceptEntry(project, "R1")).kind).toBe("problem");
	});
});

describe("network drives and small helpers", () => {
	it("recognises Windows network paths", () => {
		expect(isNetworkPath("\\\\server\\share\\a.csv", "win32")).toBe(true);
		expect(isNetworkPath("//server/share/a.csv", "win32")).toBe(true);
		expect(isNetworkPath("C:\\data\\a.csv", "win32")).toBe(false);
		expect(isNetworkPath("\\\\?\\C:\\data\\a.csv", "win32")).toBe(false);
		expect(isNetworkPath("\\\\?\\UNC\\server\\share\\a.csv", "win32")).toBe(true);
	});

	it("reads macOS's mount table", () => {
		const mounts = parseMacMountTable(
			[
				"/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)",
				"//lab@nas.local/data on /Volumes/data (smbfs, nodev, nosuid, mounted by lab)",
				"nas:/export on /Volumes/nfs share (nfs, nodev)",
			].join("\n"),
		);
		expect(mountTypeFor("/Volumes/data/tensile/a.csv", mounts)).toBe("smbfs");
		expect(mountTypeFor("/Volumes/nfs share/a.csv", mounts)).toBe("nfs");
		expect(mountTypeFor("/opt/lab/a.csv", mounts)).toBe("apfs");
	});

	it("reads Linux's mount table", () => {
		const mounts = parseLinuxMountTable(
			[
				"/dev/sda1 / ext4 rw,relatime 0 0",
				"nas:/export /mnt/lab\\040data nfs4 rw 0 0",
				"lab@host:/data /home/lab/remote fuse.sshfs rw 0 0",
			].join("\n"),
		);
		expect(mountTypeFor("/mnt/lab data/a.csv", mounts)).toBe("nfs4");
		expect(mountTypeFor("/home/lab/remote/a.csv", mounts)).toBe("fuse.sshfs");
		expect(mountTypeFor("/home/lab/a.csv", mounts)).toBe("ext4");
	});

	it("splits /raw arguments, keeping quoted paths together", () => {
		expect(splitArgs('relink R2 "/data/my run/a.csv"')).toEqual(["relink", "R2", "/data/my run/a.csv"]);
		expect(splitArgs("  add  a.csv b.csv ")).toEqual(["add", "a.csv", "b.csv"]);
	});
});
