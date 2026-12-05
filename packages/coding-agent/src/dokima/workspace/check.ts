/**
 * Dokima: checks that each raw file is still where raw.json says and still has the same fingerprint.
 */

import { stat } from "node:fs/promises";
import { FileBeingWrittenError, fingerprintFile } from "./fingerprint.ts";
import type { RawFileEntry } from "./manifest.ts";
import { isNetworkPath } from "./workspace.ts";

export type FileStatus =
	| { kind: "ok"; entry: RawFileEntry }
	/** On a network drive, only the size was checked (the full check happens when the file is used). */
	| { kind: "size_ok"; entry: RawFileEntry }
	| { kind: "changed"; entry: RawFileEntry; sizeBytes: number; sha256?: string }
	| { kind: "missing"; entry: RawFileEntry }
	| { kind: "being_written"; entry: RawFileEntry }
	| { kind: "unreadable"; entry: RawFileEntry; code: string };

export function isProblem(status: FileStatus): boolean {
	return status.kind !== "ok" && status.kind !== "size_ok";
}

/**
 * Checks one file. `quickOnNetwork`: on a network drive, compare only the size (used at session start, where a
 * full read of every file over the network could take minutes).
 */
export async function checkFile(
	entry: RawFileEntry,
	options: { quickOnNetwork?: boolean; signal?: AbortSignal } = {},
): Promise<FileStatus> {
	let size: number;
	try {
		const info = await stat(entry.path);
		if (!info.isFile()) return { kind: "missing", entry };
		size = info.size;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code ?? "unknown";
		if (code === "ENOENT" || code === "ENOTDIR") return { kind: "missing", entry };
		return { kind: "unreadable", entry, code };
	}
	if (size !== entry.size_bytes) return { kind: "changed", entry, sizeBytes: size };
	if (options.quickOnNetwork && isNetworkPath(entry.path)) return { kind: "size_ok", entry };
	try {
		const now = await fingerprintFile(entry.path, { signal: options.signal });
		if (now.sha256 === entry.sha256) return { kind: "ok", entry };
		return { kind: "changed", entry, sizeBytes: now.sizeBytes, sha256: now.sha256 };
	} catch (error) {
		if (error instanceof FileBeingWrittenError) return { kind: "being_written", entry };
		if ((error as Error).name === "AbortError") throw error;
		const code = (error as NodeJS.ErrnoException).code ?? "unknown";
		if (code === "ENOENT") return { kind: "missing", entry };
		return { kind: "unreadable", entry, code };
	}
}

export async function checkFiles(
	entries: RawFileEntry[],
	options: { quickOnNetwork?: boolean; signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {},
): Promise<FileStatus[]> {
	const statuses: FileStatus[] = [];
	for (const entry of entries) {
		options.onProgress?.(statuses.length, entries.length);
		statuses.push(await checkFile(entry, options));
	}
	return statuses;
}
