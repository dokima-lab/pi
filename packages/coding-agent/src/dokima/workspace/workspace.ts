/**
 * Dokima: where a project's workspace is, which paths belong to Dokima itself, and which paths are on a
 * network drive.
 */

import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { DOKIMA_DIR, hasDokimaManifest, MANIFEST_FILE, WORKFLOWS_DIR } from "./manifest.ts";

/**
 * A path in the form the file system compares it: letter case is ignored on macOS and Windows; Unicode forms
 * (NFC/NFD, e.g. "ü" as one or two characters) are the same name on macOS only. On Linux both are different files.
 */
function comparable(path: string): string {
	let out = resolve(path);
	if (process.platform === "darwin") out = out.normalize("NFC");
	if (process.platform === "darwin" || process.platform === "win32") out = out.toLowerCase();
	return out;
}

/** True when `a` and `b` name the same place. */
export function samePath(a: string, b: string): boolean {
	return comparable(a) === comparable(b);
}

/** True when `path` is `folder` or inside it. */
export function isInside(path: string, folder: string): boolean {
	const p = comparable(path);
	const f = comparable(folder);
	if (p === f) return true;
	return p.startsWith(f.endsWith(sep) ? f : f + sep);
}

export function realPathOrSelf(path: string): string {
	try {
		return realpathSync.native(path);
	} catch {
		return resolve(path);
	}
}

/**
 * The project folder that holds Dokima's raw.json: `cwd` or the nearest folder above it, stopping below the
 * home folder (the home folder itself is never a project). Another program's file named raw.json is passed
 * over. Undefined when there is none.
 */
export function findWorkspace(cwd: string, home = homedir()): string | undefined {
	let folder = resolve(cwd);
	while (true) {
		if (samePath(folder, home) || isFilesystemRoot(folder)) return undefined;
		if (hasDokimaManifest(folder)) return folder;
		const parent = dirname(folder);
		if (parent === folder) return undefined;
		folder = parent;
	}
}

export function isFilesystemRoot(path: string): boolean {
	const resolved = resolve(path);
	return parse(resolved).root === resolved;
}

/** Why a folder cannot become a project, or undefined when it can. */
export function workspaceRefusal(folder: string, home = homedir()): "home" | "root" | undefined {
	if (isFilesystemRoot(folder)) return "root";
	if (samePath(folder, home)) return "home";
	return undefined;
}

/** True for raw.json, workflows/ and .dokima/ of the project: Dokima's own files are never raw data. */
export function isOwnFile(path: string, root: string): boolean {
	const real = realPathOrSelf(path);
	const realRoot = realPathOrSelf(root);
	for (const base of [root, realRoot]) {
		for (const candidate of [path, real]) {
			if (samePath(candidate, join(base, MANIFEST_FILE))) return true;
			if (isInside(candidate, join(base, WORKFLOWS_DIR)) || isInside(candidate, join(base, DOKIMA_DIR))) return true;
		}
	}
	return false;
}

/** `path` relative to the project folder, with forward slashes; null when there is no relative path. */
export function relativeFromProject(path: string, root: string): string | null {
	const rel = relative(root, path);
	if (rel === "" || isAbsolute(rel)) return null;
	return rel.split(sep).join("/");
}

// --- Network drives --------------------------------------------------------------------------------------

/** Linux file system types (from /proc/self/mounts) that live on another computer. */
const LINUX_NETWORK_TYPES = new Set([
	"nfs",
	"nfs4",
	"cifs",
	"smb3",
	"smbfs",
	"afs",
	"ncpfs",
	"9p",
	"fuse.sshfs",
	"fuse.rclone",
]);

const MAC_NETWORK_TYPES = new Set(["smbfs", "nfs", "afpfs", "webdav", "cifs", "ftp"]);

export interface MountEntry {
	mountPoint: string;
	type: string;
}

/** Parses the output of macOS's `mount`: "<device> on <mount point> (<type>, <options>)". */
export function parseMacMountTable(text: string): MountEntry[] {
	const entries: MountEntry[] = [];
	for (const line of text.split("\n")) {
		const match = /^.+? on (.+) \(([^,)]+)/.exec(line);
		if (match) entries.push({ mountPoint: match[1], type: match[2].trim() });
	}
	return entries;
}

/** The type of the mount that holds `path` (the longest matching mount point). */
export function mountTypeFor(path: string, mounts: MountEntry[]): string | undefined {
	let best: MountEntry | undefined;
	for (const mount of mounts) {
		if (isInside(path, mount.mountPoint) && (!best || mount.mountPoint.length > best.mountPoint.length)) best = mount;
	}
	return best?.type;
}

/** Parses Linux's /proc/self/mounts: "<device> <mount point> <type> <options> 0 0" (spaces written as \040). */
export function parseLinuxMountTable(text: string): MountEntry[] {
	const entries: MountEntry[] = [];
	for (const line of text.split("\n")) {
		const fields = line.split(" ");
		if (fields.length < 3) continue;
		const mountPoint = fields[1].replace(/\\([0-7]{3})/g, (_, octal: string) =>
			String.fromCharCode(Number.parseInt(octal, 8)),
		);
		entries.push({ mountPoint, type: fields[2] });
	}
	return entries;
}

let mountCache: { at: number; entries: MountEntry[] } | undefined;

/** The mount table, read at most once a minute. Reading it never touches a network drive. */
function currentMounts(platform: NodeJS.Platform): MountEntry[] {
	if (!mountCache || Date.now() - mountCache.at > 60_000) {
		let entries: MountEntry[] = [];
		try {
			if (platform === "darwin") {
				entries = parseMacMountTable(execFileSync("/sbin/mount", { encoding: "utf-8", timeout: 5_000 }));
			} else if (platform === "linux") {
				entries = parseLinuxMountTable(readFileSync("/proc/self/mounts", "utf-8"));
			}
		} catch {
			// Unknown: treated as local.
		}
		mountCache = { at: Date.now(), entries };
	}
	return mountCache.entries;
}

/**
 * True when `path` is known to be on a network drive. Unknown counts as local. Windows drive letters mapped to a
 * share are not detected (only \\server\share paths are).
 */
export function isNetworkPath(
	path: string,
	platform: NodeJS.Platform = process.platform,
	options: { resolveLinks?: boolean } = {},
): boolean {
	if (platform === "win32") {
		if (/^\\\\[?.]\\UNC\\/i.test(path)) return true;
		return /^(\\\\|\/\/)/.test(path) && !/^\\\\[?.]\\/.test(path);
	}
	if (/^\/\//.test(path)) return true;
	if (platform !== "darwin" && platform !== "linux") return false;
	// Resolving links touches the file system; a search walking real folders passes resolveLinks: false, so a
	// stalled network share is never touched just to find out what it is.
	const resolved = options.resolveLinks === false ? resolve(path) : realPathOrSelf(path);
	const type = mountTypeFor(resolved, currentMounts(platform));
	return type !== undefined && (platform === "darwin" ? MAC_NETWORK_TYPES : LINUX_NETWORK_TYPES).has(type);
}
