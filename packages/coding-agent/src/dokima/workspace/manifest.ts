/**
 * Dokima: `raw.json`, the project's list of raw data files. It records where each file is and its fingerprint;
 * the files themselves are never copied, moved or written.
 *
 * Changes hold a lock and re-read the file first, so two Dokima windows on one project don't overwrite each
 * other's changes. The new file is written next to the old one and renamed over it, so a crash never leaves a
 * half-written list.
 */

import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import lockfile from "proper-lockfile";

export const MANIFEST_FILE = "raw.json";
export const DOKIMA_DIR = ".dokima";
export const WORKFLOWS_DIR = "workflows";

export interface PreviousFingerprint {
	sha256: string;
	size_bytes: number;
	accepted_at: string;
}

export interface RawFileEntry {
	/** Short name the user and the model use, for example "R1". Never reused. */
	id: string;
	/** The path as it was given (absolute). */
	path: string;
	/** The path with symbolic links resolved (the week-3 sandbox matches real paths). */
	real_path: string;
	/** The path relative to the project folder, POSIX style; null when not possible (another Windows drive). */
	path_relative: string | null;
	sha256: string;
	size_bytes: number;
	added: string;
	/** Earlier locations, oldest first, after the user relinked a moved file. */
	previous_paths: string[];
	/** Earlier fingerprints, oldest first, after the user accepted a changed file. */
	previous_fingerprints: PreviousFingerprint[];
}

export interface Manifest {
	manifest_version: 1;
	/** Number of the next id; ids are never reused, even after a file is removed from the list. */
	next_id: number;
	files: RawFileEntry[];
}

export type ManifestProblem = "unreadable" | "newer" | "foreign";

/**
 * raw.json exists but cannot be used: Dokima's list but broken ("unreadable"), written by a newer Dokima
 * ("newer"), or another program's file that happens to have the same name ("foreign").
 */
export class ManifestError extends Error {
	readonly path: string;
	readonly reason: ManifestProblem;
	constructor(path: string, reason: ManifestProblem) {
		super(`${path}: ${reason}`);
		this.path = path;
		this.reason = reason;
		this.name = "ManifestError";
	}
}

export function manifestPath(root: string): string {
	return join(root, MANIFEST_FILE);
}

export function emptyManifest(): Manifest {
	return { manifest_version: 1, next_id: 1, files: [] };
}

/** Reads raw.json, or returns undefined when the project has none. */
export function readManifest(root: string): Manifest | undefined {
	const path = manifestPath(root);
	if (!existsSync(path)) return undefined;
	if (!hasDokimaManifest(root)) throw new ManifestError(path, "foreign");
	const text = readFileSync(path, "utf-8");
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		throw new ManifestError(path, looksLikeDokimaList(text) ? "unreadable" : "foreign");
	}
	if (typeof data !== "object" || data === null || !("manifest_version" in data)) {
		throw new ManifestError(path, "foreign");
	}
	const manifest = data as Partial<Manifest>;
	if (typeof manifest.manifest_version === "number" && manifest.manifest_version > 1) {
		throw new ManifestError(path, "newer");
	}
	if (manifest.manifest_version !== 1 || !Array.isArray(manifest.files) || typeof manifest.next_id !== "number") {
		throw new ManifestError(path, "unreadable");
	}
	return manifest as Manifest;
}

function looksLikeDokimaList(text: string): boolean {
	return text.includes('"manifest_version"');
}

/**
 * True when `root` holds a raw.json that is (or, if broken, was) Dokima's list, not another program's file.
 * Only the start is read (Dokima writes `manifest_version` first), so a large file of the same name costs nothing.
 */
export function hasDokimaManifest(root: string): boolean {
	let fd: number | undefined;
	try {
		fd = openSync(manifestPath(root), "r");
		const start = Buffer.alloc(256);
		const length = readSync(fd, start, 0, start.length, 0);
		return looksLikeDokimaList(start.subarray(0, length).toString("utf-8"));
	} catch {
		return false;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

const RETRYABLE_RENAME = new Set(["EPERM", "EBUSY", "EACCES"]);

function sleep(ms: number): Promise<void> {
	return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function writeAtomically(path: string, text: string): Promise<void> {
	const temporary = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
	writeFileSync(temporary, text, "utf-8");
	// On Windows, a virus scanner or another program reading raw.json can block the rename for a moment.
	for (let attempt = 1; ; attempt++) {
		try {
			renameSync(temporary, path);
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code ?? "";
			if (!RETRYABLE_RENAME.has(code) || attempt >= 6) {
				rmSync(temporary, { force: true });
				throw error;
			}
			await sleep(50 * attempt);
		}
	}
}

/**
 * Changes raw.json under the project's lock: reads the current list (or an empty one), passes it to `change`,
 * and writes what `change` returns. `change` may return undefined to leave the file as it is.
 */
export async function updateManifest<T>(
	root: string,
	change: (manifest: Manifest) => Promise<{ manifest?: Manifest; result: T }> | { manifest?: Manifest; result: T },
): Promise<T> {
	// Refuse a broken or foreign raw.json before creating anything in the folder.
	readManifest(root);
	const dokimaDir = join(root, DOKIMA_DIR);
	mkdirSync(dokimaDir, { recursive: true });
	const release = await lockfile.lock(root, {
		realpath: false,
		lockfilePath: join(dokimaDir, "raw.json.lock"),
		stale: 30_000,
		retries: { retries: 50, minTimeout: 20, maxTimeout: 200 },
		// The default throws inside a timer and would crash Dokima; the lock only guards a short write.
		onCompromised: () => {},
	});
	try {
		const current = readManifest(root) ?? emptyManifest();
		const { manifest, result } = await change(current);
		if (manifest) await writeAtomically(manifestPath(root), `${JSON.stringify(manifest, null, 2)}\n`);
		return result;
	} finally {
		await release();
	}
}
