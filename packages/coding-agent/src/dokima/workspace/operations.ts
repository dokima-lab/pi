/**
 * Dokima: the changes a user can make to the list of raw files: take one off, relink a moved one, accept a
 * changed one. Each changes only raw.json; raw files are only read.
 */

import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { checkFile, type FileStatus } from "./check.ts";
import { fingerprintFile } from "./fingerprint.ts";
import { type RawFileEntry, readManifest, updateManifest } from "./manifest.ts";
import { realPathOrSelf, relativeFromProject, samePath } from "./workspace.ts";

export function findEntry(root: string, id: string): RawFileEntry | undefined {
	const wanted = id.trim().toUpperCase();
	return readManifest(root)?.files.find((entry) => entry.id.toUpperCase() === wanted);
}

export async function removeEntry(root: string, id: string): Promise<RawFileEntry | undefined> {
	return updateManifest(root, (manifest) => {
		const entry = manifest.files.find((file) => file.id.toUpperCase() === id.toUpperCase());
		if (!entry) return { result: undefined };
		return { manifest: { ...manifest, files: manifest.files.filter((file) => file !== entry) }, result: entry };
	});
}

export type RelinkOutcome =
	| { kind: "relinked"; entry: RawFileEntry; oldPath: string }
	| { kind: "already_there"; entry: RawFileEntry }
	| { kind: "unknown_id" }
	| { kind: "no_file" }
	| { kind: "different" };

/** Points `id` at `path`, but only when the file there has exactly the same content. */
export async function relinkEntry(root: string, id: string, path: string): Promise<RelinkOutcome> {
	if (!existsSync(path)) return { kind: "no_file" };
	const before = findEntry(root, id);
	if (!before) return { kind: "unknown_id" };
	let sha256: string;
	try {
		sha256 = (await fingerprintFile(path)).sha256;
	} catch {
		return { kind: "different" };
	}
	return updateManifest<RelinkOutcome>(root, (manifest) => {
		const index = manifest.files.findIndex((file) => file.id === before.id);
		if (index === -1) return { result: { kind: "unknown_id" } };
		const entry = manifest.files[index];
		if (entry.sha256 !== sha256) return { result: { kind: "different" } };
		if (samePath(entry.path, path)) return { result: { kind: "already_there", entry } };
		const updated: RawFileEntry = {
			...entry,
			path,
			real_path: realPathOrSelf(path),
			path_relative: relativeFromProject(path, root),
			previous_paths: [...entry.previous_paths, entry.path],
		};
		const files = [...manifest.files];
		files[index] = updated;
		return { manifest: { ...manifest, files }, result: { kind: "relinked", entry: updated, oldPath: entry.path } };
	});
}

/**
 * After `moved` was relinked from `oldPath`, the other missing files from the same old folder that are in the
 * new folder under the same name, with identical content.
 */
export async function sameFolderMatches(
	root: string,
	moved: RawFileEntry,
	oldPath: string,
): Promise<Array<{ entry: RawFileEntry; path: string }>> {
	const manifest = readManifest(root);
	if (!manifest) return [];
	const found: Array<{ entry: RawFileEntry; path: string }> = [];
	for (const entry of manifest.files) {
		if (entry.id === moved.id || !samePath(dirname(entry.path), dirname(oldPath)) || existsSync(entry.path)) continue;
		const path = join(dirname(moved.path), basename(entry.path));
		try {
			if ((await fingerprintFile(path)).sha256 === entry.sha256) found.push({ entry, path });
		} catch {
			// Not there, or unreadable.
		}
	}
	return found;
}

export type AcceptOutcome =
	| { kind: "accepted"; entry: RawFileEntry }
	| { kind: "unknown_id" }
	| { kind: "not_changed"; entry: RawFileEntry }
	| { kind: "problem"; status: FileStatus };

/** Records the file's current content as the one to use; the old fingerprint is kept. */
export async function acceptEntry(root: string, id: string, now: Date = new Date()): Promise<AcceptOutcome> {
	const before = findEntry(root, id);
	if (!before) return { kind: "unknown_id" };
	const status = await checkFile(before);
	if (status.kind === "ok") return { kind: "not_changed", entry: before };
	if (status.kind !== "changed") return { kind: "problem", status };
	// The size alone may have shown the change; take the full fingerprint of the new version.
	let current: { sha256: string; sizeBytes: number };
	try {
		current = await fingerprintFile(before.path);
	} catch {
		return { kind: "problem", status: await checkFile(before) };
	}
	return updateManifest<AcceptOutcome>(root, (manifest) => {
		const index = manifest.files.findIndex((file) => file.id === before.id);
		if (index === -1) return { result: { kind: "unknown_id" } };
		const entry = manifest.files[index];
		if (entry.sha256 === current.sha256) return { result: { kind: "not_changed", entry } };
		const updated: RawFileEntry = {
			...entry,
			sha256: current.sha256,
			size_bytes: current.sizeBytes,
			previous_fingerprints: [
				...entry.previous_fingerprints,
				{ sha256: entry.sha256, size_bytes: entry.size_bytes, accepted_at: now.toISOString() },
			],
		};
		const files = [...manifest.files];
		files[index] = updated;
		return { manifest: { ...manifest, files }, result: { kind: "accepted", entry: updated } };
	});
}
