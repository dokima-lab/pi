/**
 * Dokima: version and the plain-language messages that Dokima's own code and its small upstream
 * guards show. Kept in one file so the upstream edits stay one line each (see DOKIMA-FORK.md).
 * Messages about raw data files are in workspace/messages.ts.
 */

import { VERSION } from "../config.ts";

/** Dokima's own version. pi's version is shown next to it because it helps bug reports. */
export const DOKIMA_VERSION = "0.1.0-dev";

export function dokimaVersionLine(): string {
	return `dokima ${DOKIMA_VERSION} (pi ${VERSION})`;
}

/** The tools Dokima runs until the safety sandbox exists: they only read files. */
export const DOKIMA_READ_ONLY_TOOLS: readonly string[] = ["read", "grep", "find", "ls"];

export function dokimaToolRefusal(toolName: string): string {
	return `Dokima can only read files until the safety sandbox is ready (coming soon). The "${toolName}" tool was not run, and nothing was changed.`;
}

export const DOKIMA_NO_SHARE =
	"Dokima never uploads your session. To keep a copy, use /export, which saves it as a file on this computer.";

export const DOKIMA_NO_BUG_UPLOAD =
	"Dokima never uploads your session or reports. To report a problem, see the Dokima README; /export saves this session as a file you can attach.";

export const DOKIMA_UPDATE_MESSAGE = [
	"Dokima does not update itself yet.",
	"To update, get the newest version the same way you installed it, then start Dokima again.",
	"Nothing was downloaded or changed.",
].join("\n");

export function dokimaToolMissing(toolName: string, packages: { brew: string; winget: string; apt: string }): string {
	return [
		`Dokima could not find or download ${toolName}, which it uses to search files.`,
		"Reading files still works, but searching will not until it is installed.",
		`Next step: install it, then start Dokima again. macOS: brew install ${packages.brew}`,
		`  Windows: winget install ${packages.winget}    Debian/Ubuntu: sudo apt install ${packages.apt}`,
	].join("\n");
}

/** The default system prompt. Plugins, not the model, do the maths. */
export const DOKIMA_SYSTEM_PROMPT = `You are Dokima, an assistant for analysing lab instrument data. Be brief and exact.
- Never calculate results yourself; validated plugin tools do all calculations. If no tool exists for a calculation, say so.
- Never guess missing inputs (specimen geometry, standard, units). Ask the user.
- You can only read files for now; raw data is never changed.
- The project's raw data files are listed in raw.json with short ids (R1, R2, ...). Use add_raw_files to list new ones.
- Report values with units and say which tool and method produced them.`;

/** Read by the `/share` and `/bug` guards. Typed `boolean` so the code after the guard stays reachable for the compiler and linter. */
export const DOKIMA_BLOCKS_UPLOADS: boolean = true;
