/**
 * Dokima: the project's raw data files inside pi.
 *
 * - Session start: every listed file is checked (full fingerprint; network drives: size only). Problems are
 *   shown to the user with a next step and told to the model once.
 * - After each agent run: listed files under any path the model read or searched get a full check.
 * - The `add_raw_files` tool (the model can add files) and the `/raw` command (the user lists, adds, removes,
 *   relinks and accepts). Only the user can relink or accept: a moved file is never relinked without them.
 *
 * Messages go to the screen in the terminal UI, and to stderr in print mode (`-p`). Every error becomes a
 * plain message with a next step.
 */

import { dirname } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "../../core/extensions/types.ts";
import { resolveToCwd } from "../../core/tools/path-utils.ts";
import { resolvePath } from "../../utils/paths.ts";
import { addRawFiles } from "./add.ts";
import { checkFiles, type FileStatus, isProblem } from "./check.ts";
import { locateMissing, SEARCH_MAX_MS } from "./locate.ts";
import { ManifestError, readManifest } from "./manifest.ts";
import {
	acceptedText,
	addRefusalText,
	addResultText,
	alreadyThereText,
	cannotAcceptText,
	checkingProgress,
	type Found,
	LOCATE_NONE_OF_THESE,
	locateNoneText,
	locateNotMissingText,
	locatePickTitle,
	MODEL_NOTE_ALL_OK,
	modelNote,
	noFileText,
	notChangedText,
	problemText,
	RAW_BUSY,
	RAW_DISK_FULL,
	RAW_NETWORK_WARNING,
	RAW_NO_PROJECT,
	RAW_USAGE,
	rawCannotRead,
	rawCannotWrite,
	rawManifestProblem,
	rawUnexpected,
	rawUnknownId,
	relinkedText,
	relinkMismatchText,
	removedText,
	sameFolderCommands,
	sameFolderText,
	statusLine,
} from "./messages.ts";
import {
	acceptEntry,
	findEntry,
	type RelinkOutcome,
	relinkEntry,
	removeEntry,
	sameFolderMatches,
} from "./operations.ts";
import { findWorkspace, isInside, isNetworkPath } from "./workspace.ts";

export const ADD_RAW_FILES_TOOL = "add_raw_files";

const NOTE_TYPE = "dokima-raw-files";

const READING_TOOLS = new Set(["read", "grep", "find", "ls"]);

type Level = "info" | "warning" | "error";

function say(ctx: ExtensionContext, text: string, level: Level = "info"): void {
	if (ctx.hasUI) ctx.ui.notify(text, level);
	else process.stderr.write(`${text}\n`);
}

/** Splits command arguments on spaces, keeping "quoted parts" together. */
export function splitArgs(text: string): string[] {
	const parts: string[] = [];
	const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
	for (const match of text.matchAll(pattern)) parts.push(match[1] ?? match[2] ?? match[3]);
	return parts;
}

/** Every error as a plain message with a next step. Only a cancel (Escape) is passed on. */
export function friendlyError(error: unknown, cwd: string): string {
	if ((error as Error | undefined)?.name === "AbortError") throw error;
	if (error instanceof ManifestError) return rawManifestProblem(error.path, error.reason);
	const { code, path } = (error ?? {}) as NodeJS.ErrnoException;
	const { syscall } = (error ?? {}) as NodeJS.ErrnoException;
	if (code === "ELOCKED") return RAW_BUSY;
	// On Windows another program (often a virus scanner) can hold raw.json open for a moment.
	if (syscall === "rename" && (code === "EBUSY" || (code === "EPERM" && process.platform === "win32")))
		return RAW_BUSY;
	const denied = code === "EACCES" || code === "EPERM" || code === "EROFS";
	// Dokima writes only by creating folders, writing a temporary file and renaming it over raw.json.
	const writing = syscall === "mkdir" || syscall === "rename" || (syscall === "open" && (path ?? "").endsWith(".tmp"));
	if (denied && writing) return rawCannotWrite(path ? dirname(path) : cwd);
	if (denied) return rawCannotRead(path ?? cwd);
	if (code === "ENOSPC") return RAW_DISK_FULL;
	return rawUnexpected(code ?? (error instanceof Error ? error.message : String(error)));
}

/** The text of the last raw-file note in this session's history, if any. */
function lastNoteInSession(ctx: ExtensionContext): string | undefined {
	let last: string | undefined;
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type === "custom_message" && entry.customType === NOTE_TYPE) {
			last = typeof entry.content === "string" ? entry.content : JSON.stringify(entry.content);
		}
	}
	return last;
}

export function registerWorkspace(pi: ExtensionAPI): void {
	/** Told to the model before its next run. */
	let pendingNote: string | undefined;
	/** Paths the model read or searched in the current run. */
	const touched = new Set<string>();

	function addNote(text: string): void {
		pendingNote = pendingNote ? `${pendingNote}\n\n${text}` : text;
	}

	/** Explains problems to the user and the model. Missing files are looked for first (bounded). */
	async function report(ctx: ExtensionContext, root: string, statuses: FileStatus[]): Promise<void> {
		const problems = statuses.filter(isProblem);
		if (problems.length === 0) return;
		const deadline = Date.now() + SEARCH_MAX_MS;
		const texts: string[] = [];
		for (const status of problems) {
			let found: Found | undefined;
			if (status.kind === "missing") found = await locateMissing(status.entry, { root, deadline });
			texts.push(problemText(status, found));
		}
		say(ctx, texts.join("\n\n"), "warning");
		addNote(modelNote(problems));
	}

	pi.on("session_start", async (_event, ctx) => {
		touched.clear();
		pendingNote = undefined;
		const root = findWorkspace(ctx.cwd);
		if (!root) return;
		try {
			const manifest = readManifest(root);
			if (!manifest) return;
			const statuses = await checkFiles(manifest.files, {
				quickOnNetwork: true,
				onProgress: (done, total) => {
					if (ctx.hasUI) ctx.ui.setStatus(NOTE_TYPE, checkingProgress(done + 1, total));
				},
			});
			if (ctx.hasUI) ctx.ui.setStatus(NOTE_TYPE, undefined);
			if (manifest.files.some((entry) => isNetworkPath(entry.path))) say(ctx, RAW_NETWORK_WARNING, "warning");
			await report(ctx, root, statuses);
			// A resumed session may still hold an earlier warning: tell the model it no longer applies.
			const last = lastNoteInSession(ctx);
			if (!statuses.some(isProblem) && last !== undefined && last !== MODEL_NOTE_ALL_OK) addNote(MODEL_NOTE_ALL_OK);
		} catch (error) {
			if (ctx.hasUI) ctx.ui.setStatus(NOTE_TYPE, undefined);
			say(ctx, friendlyError(error, ctx.cwd), "error");
		}
	});

	pi.on("tool_result", async (event, ctx) => {
		if (!READING_TOOLS.has(event.toolName)) return undefined;
		const path = typeof event.input.path === "string" && event.input.path !== "" ? event.input.path : ".";
		// The same resolution the file tools use, so the path matches what was actually read.
		touched.add(resolveToCwd(path, ctx.cwd));
		return undefined;
	});

	pi.on("agent_settled", async (_event, ctx) => {
		const paths = [...touched];
		touched.clear();
		if (paths.length === 0) return;
		const root = findWorkspace(ctx.cwd);
		if (!root) return;
		try {
			const files = readManifest(root)?.files ?? [];
			const used = files.filter((entry) =>
				paths.some((path) => isInside(entry.path, path) || isInside(entry.real_path, path)),
			);
			await report(ctx, root, await checkFiles(used));
		} catch (error) {
			say(ctx, friendlyError(error, ctx.cwd), "error");
		}
	});

	pi.on("before_agent_start", async () => {
		if (!pendingNote) return undefined;
		const content = pendingNote;
		pendingNote = undefined;
		return { message: { customType: NOTE_TYPE, content, display: false } };
	});

	pi.registerTool({
		name: ADD_RAW_FILES_TOOL,
		label: "Add raw data files",
		description:
			"Adds raw data files, or every file in a folder, to this project's list of raw data (raw.json), so that Dokima can later prove they were not changed. Dokima records each file's place and fingerprint; it never copies, moves or changes the files. Each file gets a short id (R1, R2, ...). The first add makes the current folder a Dokima project. Use it when the user wants to work with data files that are not listed yet.",
		parameters: Type.Object({
			paths: Type.Array(
				Type.String({ description: "A file or folder (absolute, or relative to the current folder)" }),
				{
					minItems: 1,
				},
			),
		}),
		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			let text: string;
			try {
				const outcome = await addRawFiles(params.paths, ctx.cwd, {
					signal,
					onProgress: (done, total) =>
						onUpdate?.({
							content: [{ type: "text", text: `Fingerprinting ${done} of ${total} files` }],
							details: {},
						}),
				});
				text = "kind" in outcome ? addRefusalText(outcome) : addResultText(outcome);
			} catch (error) {
				text = friendlyError(error, ctx.cwd);
			}
			return { content: [{ type: "text", text }], details: {} };
		},
	});

	pi.registerCommand("raw", {
		description: "Raw data files: list and check them, add, remove, locate, relink, accept",
		handler: async (args, ctx) => {
			const [sub = "", ...rest] = splitArgs(args);
			try {
				await runRaw(sub.toLowerCase(), rest, ctx);
			} catch (error) {
				say(ctx, friendlyError(error, ctx.cwd), "error");
			}
		},
	});

	async function runRaw(sub: string, rest: string[], ctx: ExtensionContext): Promise<void> {
		if (sub === "add") {
			if (rest.length === 0) return say(ctx, RAW_USAGE);
			const outcome = await addRawFiles(rest, ctx.cwd);
			const text = "kind" in outcome ? addRefusalText(outcome) : addResultText(outcome);
			say(ctx, text, "kind" in outcome ? "warning" : "info");
			addNote(`The user ran /raw add. Result:\n${text}`);
			return;
		}
		if (sub === "help") return say(ctx, RAW_USAGE);

		const root = findWorkspace(ctx.cwd);
		if (!root) return say(ctx, RAW_NO_PROJECT, "warning");

		if (sub === "" || sub === "list" || sub === "check") {
			const files = readManifest(root)?.files ?? [];
			const statuses = await checkFiles(files);
			say(ctx, files.length === 0 ? "The list of raw data files is empty." : statuses.map(statusLine).join("\n"));
			await report(ctx, root, statuses);
			return;
		}

		const id = rest[0];
		if (!["remove", "locate", "relink", "accept"].includes(sub) || !id) return say(ctx, RAW_USAGE);
		const entry = findEntry(root, id);
		if (!entry) return say(ctx, rawUnknownId(id), "warning");

		if (sub === "remove") {
			const removed = await removeEntry(root, entry.id);
			if (removed) {
				say(ctx, removedText(removed));
				addNote(`The user took ${removed.id} (${removed.path}) off the list of raw data files.`);
			}
			return;
		}

		if (sub === "accept") {
			const outcome = await acceptEntry(root, entry.id);
			if (outcome.kind === "accepted") {
				say(ctx, acceptedText(outcome.entry));
				addNote(
					`The user accepted the new version of ${outcome.entry.id} (${outcome.entry.path}); it can be used again.`,
				);
			} else if (outcome.kind === "not_changed") say(ctx, notChangedText(outcome.entry));
			else if (outcome.kind === "problem") say(ctx, cannotAcceptText(outcome.status), "warning");
			else say(ctx, rawUnknownId(id), "warning");
			return;
		}

		if (sub === "relink") {
			if (!rest[1]) return say(ctx, RAW_USAGE);
			await relink(ctx, root, entry.id, resolvePath(rest[1], ctx.cwd));
			return;
		}

		// locate
		const folder = rest[1] ? resolvePath(rest[1], ctx.cwd) : undefined;
		const [status] = await checkFiles([entry]);
		if (status.kind !== "missing") return say(ctx, locateNotMissingText(entry));
		const found = await locateMissing(entry, { root, folder });
		if (found.candidates.length === 0) return say(ctx, locateNoneText(entry, folder, found.limitHit), "warning");
		if (!ctx.hasUI) return say(ctx, problemText(status, found));
		const choice = await ctx.ui.select(locatePickTitle(entry), [...found.candidates, LOCATE_NONE_OF_THESE]);
		if (choice && choice !== LOCATE_NONE_OF_THESE) await relink(ctx, root, entry.id, choice);
	}

	/** Reports one relink; true when the file was relinked. */
	function relinkReport(ctx: ExtensionContext, id: string, path: string, outcome: RelinkOutcome): boolean {
		if (outcome.kind === "relinked") {
			say(ctx, relinkedText(outcome.entry, outcome.oldPath));
			addNote(`The user relinked ${outcome.entry.id}: it is now at ${outcome.entry.path} (identical content).`);
			return true;
		}
		if (outcome.kind === "no_file") say(ctx, noFileText(path), "warning");
		else if (outcome.kind === "different") say(ctx, relinkMismatchText(id, path), "warning");
		else if (outcome.kind === "already_there") say(ctx, alreadyThereText(outcome.entry));
		else say(ctx, rawUnknownId(id), "warning");
		return false;
	}

	/** Relinks one file (the user asked for it), then offers the others missing from the same folder, once. */
	async function relink(ctx: ExtensionContext, root: string, id: string, path: string): Promise<void> {
		const outcome = await relinkEntry(root, id, path);
		if (!relinkReport(ctx, id, path, outcome) || outcome.kind !== "relinked") return;
		const others = await sameFolderMatches(root, outcome.entry, outcome.oldPath);
		if (others.length === 0) return;
		if (!ctx.hasUI) return say(ctx, `${sameFolderText(others)}\n${sameFolderCommands(others)}`);
		if (await ctx.ui.confirm("Relink these too?", sameFolderText(others))) {
			for (const other of others) {
				relinkReport(ctx, other.entry.id, other.path, await relinkEntry(root, other.entry.id, other.path));
			}
		}
	}
}
