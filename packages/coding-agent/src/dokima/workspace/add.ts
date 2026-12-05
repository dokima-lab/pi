/**
 * Dokima: adds raw data files to the project's list. Files are read (to fingerprint them), never copied or
 * written. The first add creates the project's workspace in the current folder.
 */

import { mkdirSync } from "node:fs";
import { lstat, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { resolvePath } from "../../utils/paths.ts";
import { FileBeingWrittenError, type Fingerprint, fingerprintFile } from "./fingerprint.ts";
import { DOKIMA_DIR, type RawFileEntry, readManifest, updateManifest, WORKFLOWS_DIR } from "./manifest.ts";
import {
	findWorkspace,
	isOwnFile,
	realPathOrSelf,
	relativeFromProject,
	samePath,
	workspaceRefusal,
} from "./workspace.ts";

export const ADD_MAX_FILES = 1000;

export type SkipReason = "not_found" | "own_file" | "being_written" | "unreadable" | "link_in_folder";

export interface AddResult {
	root: string;
	created: boolean;
	added: RawFileEntry[];
	/** Added, but another listed file has the same content. */
	sameContent: Array<{ entry: RawFileEntry; sameAs: RawFileEntry }>;
	/** Already listed with the same content. */
	alreadyListed: RawFileEntry[];
	/** Already listed, but the content differs from the recorded fingerprint. */
	changed: RawFileEntry[];
	skipped: Array<{ path: string; reason: SkipReason }>;
}

export type AddRefusal =
	| { kind: "refused"; reason: "home" | "root"; folder: string }
	| { kind: "too_many"; count: number }
	| { kind: "nothing" };

/** Expands the given paths into files: folders are searched (hidden names and links skipped). */
async function collectFiles(
	paths: string[],
	cwd: string,
	root: string,
	skipped: AddResult["skipped"],
): Promise<string[] | { tooMany: number }> {
	const files: string[] = [];
	for (const given of paths) {
		// Exactly the name typed (with ~ expanded); unlike the file tools, no "@" or space clean-up.
		const path = resolvePath(given, cwd);
		let info: Awaited<ReturnType<typeof stat>>;
		try {
			info = await stat(path);
		} catch {
			skipped.push({ path, reason: "not_found" });
			continue;
		}
		if (info.isFile()) {
			if (isOwnFile(path, root)) skipped.push({ path, reason: "own_file" });
			else files.push(path);
			continue;
		}
		if (!info.isDirectory()) continue;
		const queue = [path];
		while (queue.length > 0) {
			const folder = queue.shift() as string;
			if (isOwnFile(folder, root)) continue;
			let names: string[];
			try {
				names = (await readdir(folder)).sort();
			} catch {
				skipped.push({ path: folder, reason: "unreadable" });
				continue;
			}
			for (const name of names) {
				if (name.startsWith(".")) continue;
				const child = join(folder, name);
				const link = await lstat(child).catch(() => undefined);
				if (!link) continue;
				if (link.isSymbolicLink()) {
					skipped.push({ path: child, reason: "link_in_folder" });
				} else if (link.isDirectory()) {
					queue.push(child);
				} else if (link.isFile()) {
					if (isOwnFile(child, root)) continue;
					files.push(child);
					if (files.length > ADD_MAX_FILES) return { tooMany: files.length };
				}
			}
		}
	}
	if (files.length > ADD_MAX_FILES) return { tooMany: files.length };
	return files;
}

export async function addRawFiles(
	paths: string[],
	cwd: string,
	options: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void; now?: () => Date } = {},
): Promise<AddResult | AddRefusal> {
	const existing = findWorkspace(cwd);
	const root = existing ?? cwd;
	if (!existing) {
		const reason = workspaceRefusal(root);
		if (reason) return { kind: "refused", reason, folder: root };
	}
	// A broken raw.json, or another program's file with that name, is refused before anything is created.
	readManifest(root);
	const skipped: AddResult["skipped"] = [];
	const files = await collectFiles(paths, cwd, root, skipped);
	if (!Array.isArray(files)) return { kind: "too_many", count: files.tooMany };
	if (files.length === 0 && skipped.length === 0) return { kind: "nothing" };

	// Fingerprint outside the lock (it can take a while); a file being written is skipped.
	const prints = new Map<string, Fingerprint>();
	for (const [index, path] of files.entries()) {
		options.signal?.throwIfAborted();
		try {
			prints.set(path, await fingerprintFile(path, { signal: options.signal }));
		} catch (error) {
			if ((error as Error).name === "AbortError") throw error;
			skipped.push({ path, reason: error instanceof FileBeingWrittenError ? "being_written" : "unreadable" });
		}
		options.onProgress?.(index + 1, files.length);
	}

	const empty: AddResult = {
		root,
		created: false,
		added: [],
		sameContent: [],
		alreadyListed: [],
		changed: [],
		skipped,
	};
	// Nothing readable to add: don't create a workspace (or touch raw.json) for nothing.
	if (prints.size === 0) return empty;
	if (!existing) {
		mkdirSync(join(root, DOKIMA_DIR), { recursive: true });
		mkdirSync(join(root, WORKFLOWS_DIR), { recursive: true });
	}
	const now = (options.now ?? (() => new Date()))().toISOString();
	return updateManifest<AddResult>(root, (manifest) => {
		const result: AddResult = { ...empty, created: !existing };
		const listed = [...manifest.files];
		let nextId = manifest.next_id;
		for (const [path, print] of prints) {
			const realPath = realPathOrSelf(path);
			const known = listed.find((entry) => samePath(entry.path, path) || samePath(entry.real_path, realPath));
			if (known) {
				if (known.sha256 === print.sha256) result.alreadyListed.push(known);
				else result.changed.push(known);
				continue;
			}
			const entry: RawFileEntry = {
				id: `R${nextId++}`,
				path,
				real_path: realPath,
				path_relative: relativeFromProject(path, root),
				sha256: print.sha256,
				size_bytes: print.sizeBytes,
				added: now,
				previous_paths: [],
				previous_fingerprints: [],
			};
			const twin = listed.find((other) => other.sha256 === print.sha256);
			if (twin) result.sameContent.push({ entry, sameAs: twin });
			else result.added.push(entry);
			listed.push(entry);
		}
		const grew = nextId !== manifest.next_id;
		return { manifest: grew ? { ...manifest, next_id: nextId, files: listed } : undefined, result };
	});
}
