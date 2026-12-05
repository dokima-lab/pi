/**
 * Dokima: every message about the project's raw data files, in plain words with a next step.
 */

import type { AddRefusal, AddResult, SkipReason } from "./add.ts";
import type { FileStatus } from "./check.ts";
import type { ManifestProblem, RawFileEntry } from "./manifest.ts";

export function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} bytes`;
	const units = ["KB", "MB", "GB", "TB"];
	let value = bytes / 1024;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

/** Quotes a path for a command the user can type. */
function q(path: string): string {
	return `"${path}"`;
}

function name(entry: RawFileEntry): string {
	return `${entry.id} (${entry.path})`;
}

export const RAW_USAGE = [
	"Raw data files of this project:",
	"  /raw                       list them and check that none changed",
	"  /raw add <file or folder>  add files (they are fingerprinted, never copied or changed)",
	"  /raw remove R3             take a file off the list (the file itself is not touched)",
	"  /raw locate R2 [folder]    look for a missing file (in a folder you name)",
	'  /raw relink R2 "<path>"    use the file at <path> for R2 (only if its content is identical)',
	"  /raw accept R2             use the new version of a changed file from now on",
].join("\n");

export const RAW_NO_PROJECT =
	"This folder is not a Dokima project yet: it has no list of raw data files. Next step: type /raw add <file or folder> to add your data.";

export function rawUnknownId(id: string): string {
	return `There is no raw file "${id}" in this project. Next step: type /raw to see the list.`;
}

export function rawManifestProblem(path: string, reason: ManifestProblem): string {
	if (reason === "foreign") {
		return `${path} is not Dokima's list of raw data files: another program's file has that name. Dokima did not change it, and needs that name for its own list. Next step: start Dokima in a different folder (for example a new folder for this project) and add the files from there.`;
	}
	if (reason === "newer") {
		return `${path} was written by a newer version of Dokima, so this version leaves it alone. Next step: update Dokima.`;
	}
	return `${path} (the list of raw data files) could not be read: it is not valid. Dokima did not change it. Next step: if it was edited by hand, undo the edit; otherwise restore it from a backup.`;
}

export function rawCannotWrite(folder: string): string {
	return `Dokima cannot save its list of raw data files in ${folder}: it is not allowed to write there (the folder may be read-only or protected). Nothing was changed. Next step: start Dokima in a folder you can write to, for example a new folder for this project in your Documents.`;
}

export function rawCannotRead(path: string): string {
	return `Dokima is not allowed to read ${path}. Nothing was changed. Next step: check the file's permissions (or whether another program has it locked), then try again.`;
}

export const RAW_DISK_FULL =
	"Dokima cannot save its list of raw data files: the disk is full. Nothing was changed. Next step: free some space, then try again.";

export function rawUnexpected(detail: string): string {
	return `Something went wrong while handling the list of raw data files (${detail}). Your raw data files were not changed. Next step: try again; if it keeps happening, report it with this message.`;
}

export const RAW_BUSY =
	"Another Dokima window is changing this project's list of raw data files. Nothing was changed. Next step: try again in a moment.";

// --- Status of each file ----------------------------------------------------------------------------------

export function statusLine(status: FileStatus): string {
	const e = status.entry;
	switch (status.kind) {
		case "ok":
			return `${e.id}  unchanged         ${e.path}`;
		case "size_ok":
			return `${e.id}  size unchanged    ${e.path}  (network drive: full check when it is used)`;
		case "changed":
			return `${e.id}  CHANGED           ${e.path}`;
		case "missing":
			return `${e.id}  MISSING           ${e.path}`;
		case "being_written":
			return `${e.id}  BEING WRITTEN?    ${e.path}`;
		case "unreadable":
			return `${e.id}  CANNOT BE READ    ${e.path}`;
	}
}

export interface Found {
	candidates: string[];
	limitHit: boolean;
}

/** The user-facing explanation of one problem, with the next step. */
export function problemText(status: FileStatus, found?: Found): string {
	const e = status.entry;
	switch (status.kind) {
		case "missing": {
			const lines = [`${name(e)} is missing: there is no file at that place any more.`];
			if (found && found.candidates.length === 1) {
				lines.push(
					`Dokima found a file with exactly the same content at ${found.candidates[0]}.`,
					`Next step: if it is the same file, type /raw relink ${e.id} ${q(found.candidates[0])}`,
				);
			} else if (found && found.candidates.length > 1) {
				lines.push(
					"Dokima found several files with exactly the same content (perhaps copies):",
					...found.candidates.map((path) => `  ${path}`),
					`Next step: pick the right one with /raw relink ${e.id} "<path>"`,
				);
			} else {
				if (found?.limitHit) {
					lines.push(
						"Dokima searched nearby folders but had to stop early (too many files, or it took too long).",
					);
				}
				lines.push(
					`Next step: if it was moved, type /raw locate ${e.id} <folder where it is now>; if it is gone for good, type /raw remove ${e.id}`,
				);
			}
			return lines.join("\n");
		}
		case "changed":
			return [
				`${name(e)} has changed since it was added: its content no longer matches its fingerprint.`,
				"Results made from the earlier version may not match it.",
				`Next step: put the original file back, or type /raw accept ${e.id} if the new version is the one to use.`,
			].join("\n");
		case "being_written":
			return [
				`${name(e)} changed while Dokima was reading it, so a program may still be writing it.`,
				"Next step: wait until the instrument or program has finished, then type /raw to check again.",
			].join("\n");
		case "unreadable":
			return [
				`${name(e)} could not be read (${status.code}).`,
				"Next step: check that you are allowed to read it and that the drive is connected, then type /raw.",
			].join("\n");
		default:
			return "";
	}
}

export const RAW_NETWORK_WARNING =
	"Some raw data files are on a network drive. Dokima can notice when they change, but cannot stop other computers from changing them. They are fully checked when they are used.";

/** Added once to the model's context so it does not use a file with a problem without saying so. */
export function modelNote(problems: FileStatus[]): string {
	const lines = [
		"Dokima checked this project's raw data files (listed in raw.json). Problems:",
		...problems.map((status) => {
			const e = status.entry;
			switch (status.kind) {
				case "missing":
					return `- ${e.id} (${e.path}) is missing.`;
				case "changed":
					return `- ${e.id} (${e.path}) changed since it was added; its fingerprint no longer matches.`;
				case "being_written":
					return `- ${e.id} (${e.path}) may still be being written.`;
				default:
					return `- ${e.id} (${e.path}) cannot be read.`;
			}
		}),
		"Do not use these files for results. The user has been told how to fix them (with /raw commands, which only the user can run). Mention the problem if the user's request involves these files.",
	];
	return lines.join("\n");
}

// --- Adding -----------------------------------------------------------------------------------------------

const SKIP_REASONS: Record<SkipReason, string> = {
	not_found: "not found",
	own_file: "this is Dokima's own project file, not raw data",
	being_written: "it changed while being read, so a program may still be writing it; add it again when it is finished",
	unreadable: "it could not be read",
	link_in_folder: "a link inside a folder is skipped; add the file it points to directly if you need it",
};

export function addRefusalText(refusal: AddRefusal): string {
	switch (refusal.kind) {
		case "refused":
			return [
				refusal.reason === "home"
					? `Dokima will not make your home folder (${refusal.folder}) a project: everything in it would count as part of the project.`
					: `Dokima will not make the top of a drive (${refusal.folder}) a project.`,
				"Nothing was added. Next step: make a folder for this project (for example Documents/tensile-batch3), start Dokima in it, and add the files again.",
			].join("\n");
		case "too_many":
			return `That would add more than 1,000 files, which is more than Dokima adds at once. Nothing was added. Next step: add the folders that hold the raw data one at a time.`;
		case "nothing":
			return "No raw data files were found in what was given (hidden files and special files are skipped). Nothing was added. Next step: check the path, or name the files directly.";
	}
}

export function addResultText(result: AddResult): string {
	const lines: string[] = [];
	if (result.created) {
		lines.push(`Started a Dokima project in ${result.root} (raw.json lists the raw data files).`);
	}
	const added = [...result.added, ...result.sameContent.map((item) => item.entry)];
	if (added.length > 0) {
		lines.push(
			`Added ${added.length} raw data file${added.length === 1 ? "" : "s"} (fingerprinted; not copied or changed):`,
		);
		for (const entry of result.added) lines.push(`  ${entry.id}  ${entry.path}  (${formatSize(entry.size_bytes)})`);
		for (const { entry, sameAs } of result.sameContent) {
			lines.push(`  ${entry.id}  ${entry.path}  (same content as ${sameAs.id}, ${sameAs.path})`);
		}
	}
	for (const entry of result.alreadyListed) lines.push(`Already listed: ${entry.id}  ${entry.path}`);
	for (const entry of result.changed) {
		lines.push(
			`${entry.id} (${entry.path}) is already listed, but its content has changed since it was added. Type /raw accept ${entry.id} if the new version is the one to use.`,
		);
	}
	for (const skip of result.skipped) lines.push(`Not added: ${skip.path}: ${SKIP_REASONS[skip.reason]}.`);
	if (lines.length === 0) lines.push("Nothing was added.");
	return lines.join("\n");
}

// --- Remove, relink, accept, locate ------------------------------------------------------------------------

export function removedText(entry: RawFileEntry): string {
	return `${entry.id} (${entry.path}) was taken off the list. The file itself was not touched. The id ${entry.id} will not be used again.`;
}

export function relinkedText(entry: RawFileEntry, oldPath: string): string {
	return `${entry.id} now points to ${entry.path}. Its content is identical (same fingerprint). The old place, ${oldPath}, is kept in raw.json.`;
}

export function relinkMismatchText(id: string, path: string): string {
	return [
		`${path} is not the same file as ${id}: its content is different. Nothing was changed.`,
		`Next step: check that you picked the right file, or type /raw locate ${id} <folder> to search a folder.`,
		`If the file was moved and also changed, type /raw remove ${id}, then /raw add "${path}" (it gets a new id).`,
	].join("\n");
}

export function alreadyThereText(entry: RawFileEntry): string {
	return `${entry.id} already points to ${entry.path}. Nothing was changed.`;
}

export function noFileText(path: string): string {
	return `There is no file at ${path}. Nothing was changed. Next step: check the path (put it in quotes if it has spaces).`;
}

export function sameFolderText(found: Array<{ entry: RawFileEntry; path: string }>): string {
	return [
		"Other missing files from the same folder are there too, with identical content:",
		...found.map(({ entry, path }) => `  ${entry.id}  ${path}`),
	].join("\n");
}

export function sameFolderCommands(found: Array<{ entry: RawFileEntry; path: string }>): string {
	return ["To use them, type:", ...found.map(({ entry, path }) => `  /raw relink ${entry.id} ${q(path)}`)].join("\n");
}

export function acceptedText(entry: RawFileEntry): string {
	return `${entry.id} (${entry.path}) now has its new fingerprint; the old one is kept in raw.json. Results made from the old version no longer match this file.`;
}

export function notChangedText(entry: RawFileEntry): string {
	return `${entry.id} (${entry.path}) has not changed, so there is nothing to accept.`;
}

export function cannotAcceptText(status: FileStatus): string {
	return `${status.entry.id} cannot be accepted now. ${problemText(status)}`;
}

export function locateNoneText(entry: RawFileEntry, folder: string | undefined, limitHit: boolean): string {
	const where = folder ? `in ${folder}` : "near its old place";
	return [
		`No file with the same content as ${entry.id} was found ${where}${limitHit ? " (the search stopped early: too many files, or it took too long)" : ""}.`,
		`Next step: type /raw locate ${entry.id} <folder> with the folder where it is now, or /raw remove ${entry.id} if it is gone.`,
	].join("\n");
}

export function locateNotMissingText(entry: RawFileEntry): string {
	return `${entry.id} is not missing: it is still at ${entry.path}. Next step: type /raw to check all files.`;
}

/** Told to the model when an earlier warning in this session's history no longer applies. */
export const MODEL_NOTE_ALL_OK =
	"Dokima checked this project's raw data files again: all of them are now unchanged and in place. Earlier warnings about them no longer apply.";

export function checkingProgress(done: number, total: number): string {
	return `Checking raw data files: ${done} of ${total}`;
}

export const LOCATE_NONE_OF_THESE = "None of these";

export function locatePickTitle(entry: RawFileEntry): string {
	return `Use one of these for ${entry.id} (${entry.path})? They have exactly the same content.`;
}
