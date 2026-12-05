/**
 * Dokima: looks for a raw file that is missing from its recorded place (moved or renamed). A file counts as
 * found only if its full fingerprint matches. Nothing is relinked here: the user decides.
 */

import { type Dirent, existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fingerprintFile } from "./fingerprint.ts";
import type { RawFileEntry } from "./manifest.ts";
import { isFilesystemRoot, isInside, isNetworkPath, samePath } from "./workspace.ts";

export const SEARCH_MAX_ENTRIES = 20_000;
export const SEARCH_MAX_MS = 10_000;

export interface LocateResult {
	/** Paths whose content is identical to the missing file. */
	candidates: string[];
	/** The search stopped early (too many files, or it took too long); the file may still be elsewhere. */
	limitHit: boolean;
}

export interface LocateOptions {
	root: string;
	/** A folder the user picked: only this folder is searched (network drives included). */
	folder?: string;
	maxEntries?: number;
	/** Time limit, shared by everything this search does. */
	deadline?: number;
	home?: string;
	signal?: AbortSignal;
}

function fold(name: string): string {
	const folded = name.normalize("NFC");
	return process.platform === "linux" ? folded : folded.toLowerCase();
}

async function sizeOf(path: string): Promise<number | undefined> {
	try {
		const info = await stat(path);
		return info.isFile() ? info.size : undefined;
	} catch {
		return undefined;
	}
}

async function matches(path: string, entry: RawFileEntry, signal?: AbortSignal): Promise<boolean> {
	if ((await sizeOf(path)) !== entry.size_bytes) return false;
	try {
		return (await fingerprintFile(path, { signal })).sha256 === entry.sha256;
	} catch {
		return false;
	}
}

/** The places to search automatically: the original folder, its parent and grandparent that still exist. */
function searchFolders(entry: RawFileEntry, home: string): string[] {
	const folders: string[] = [];
	let folder = dirname(entry.path);
	for (let level = 0; level < 3; level++) {
		if (isFilesystemRoot(folder) || samePath(folder, home)) break;
		if (existsSync(folder) && !isNetworkPath(folder)) folders.push(folder);
		const parent = dirname(folder);
		if (parent === folder) break;
		folder = parent;
	}
	return folders;
}

export async function locateMissing(entry: RawFileEntry, options: LocateOptions): Promise<LocateResult> {
	const deadline = options.deadline ?? Date.now() + SEARCH_MAX_MS;
	const maxEntries = options.maxEntries ?? SEARCH_MAX_ENTRIES;
	const home = options.home ?? homedir();
	const found = new Set<string>();
	const add = (path: string) => found.add(resolve(path));

	// 1. The project and its data moved together: the relative path still leads to the file.
	if (!options.folder && entry.path_relative !== null) {
		const fromProject = resolve(options.root, entry.path_relative);
		if (!samePath(fromProject, entry.path) && (await matches(fromProject, entry, options.signal))) add(fromProject);
	}

	// 2. Same folder, name differs only in letter case or Unicode form.
	if (!options.folder && existsSync(dirname(entry.path))) {
		const wanted = fold(basename(entry.path));
		try {
			for (const name of await readdir(dirname(entry.path))) {
				const path = join(dirname(entry.path), name);
				if (fold(name) === wanted && (await matches(path, entry, options.signal))) add(path);
			}
		} catch {
			// Unreadable folder: skipped.
		}
	}

	// 3. Walk the folders (breadth first, hidden folders and links skipped) and collect files of the same size.
	const roots = options.folder ? [resolve(options.folder)] : searchFolders(entry, home);
	const sameSize: string[] = [];
	const done: string[] = [];
	let seen = 0;
	let limitHit = false;
	walk: for (const start of roots) {
		const queue = [start];
		while (queue.length > 0) {
			const folder = queue.shift() as string;
			if (done.some((searched) => isInside(folder, searched))) continue;
			let entries: Dirent[];
			try {
				entries = await readdir(folder, { withFileTypes: true });
			} catch {
				continue;
			}
			for (const item of entries) {
				options.signal?.throwIfAborted();
				if (++seen > maxEntries || Date.now() > deadline) {
					limitHit = true;
					break walk;
				}
				if (item.isSymbolicLink()) continue;
				const path = join(folder, item.name);
				if (item.isDirectory()) {
					// A network share mounted nearby (e.g. under /Volumes) is searched only if the user names it.
					if (
						!item.name.startsWith(".") &&
						(options.folder || !isNetworkPath(path, process.platform, { resolveLinks: false }))
					)
						queue.push(path);
				} else if (item.isFile() && !found.has(resolve(path)) && (await sizeOf(path)) === entry.size_bytes) {
					sameSize.push(path);
				}
			}
		}
		done.push(start);
	}

	// 4. Fingerprint the same-size files, those with the same name first.
	const name = fold(basename(entry.path));
	sameSize.sort((a, b) => Number(fold(basename(b)) === name) - Number(fold(basename(a)) === name));
	for (const path of sameSize) {
		if (Date.now() > deadline) {
			limitHit = true;
			break;
		}
		if (await matches(path, entry, options.signal)) add(path);
	}

	return { candidates: [...found].filter((path) => !samePath(path, entry.path)), limitHit };
}
