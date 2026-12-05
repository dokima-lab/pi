/**
 * Dokima: the fingerprint (SHA-256) of a raw data file. The file is only ever opened for reading.
 *
 * There is no cache: every fingerprint is computed from the file's bytes, so a changed file can never be
 * reported as unchanged. If the file changes while it is being read (an instrument still exporting), the
 * result is thrown away.
 */

import { createHash } from "node:crypto";
import { type BigIntStats, createReadStream } from "node:fs";
import { stat } from "node:fs/promises";

export interface Fingerprint {
	sha256: string;
	sizeBytes: number;
}

/** The file changed while it was being fingerprinted. */
export class FileBeingWrittenError extends Error {
	readonly path: string;
	constructor(path: string) {
		super(`${path} changed while it was being read`);
		this.path = path;
		this.name = "FileBeingWrittenError";
	}
}

const READ_SIZE = 1024 * 1024;

function sameState(before: BigIntStats, after: BigIntStats): boolean {
	return before.size === after.size && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs;
}

/**
 * Reads the whole file and returns its SHA-256 and size. `onProgress` gets the number of bytes read so far.
 * Throws FileBeingWrittenError if the file's size or times changed during the read.
 */
export async function fingerprintFile(
	path: string,
	options: { signal?: AbortSignal; onProgress?: (bytesRead: number, sizeBytes: number) => void } = {},
): Promise<Fingerprint> {
	const before = await stat(path, { bigint: true });
	const hash = createHash("sha256");
	let bytesRead = 0;
	const stream = createReadStream(path, { highWaterMark: READ_SIZE, signal: options.signal });
	for await (const chunk of stream) {
		hash.update(chunk as Buffer);
		bytesRead += (chunk as Buffer).length;
		options.onProgress?.(bytesRead, Number(before.size));
	}
	const after = await stat(path, { bigint: true });
	if (!sameState(before, after) || BigInt(bytesRead) !== after.size) throw new FileBeingWrittenError(path);
	return { sha256: hash.digest("hex"), sizeBytes: bytesRead };
}
