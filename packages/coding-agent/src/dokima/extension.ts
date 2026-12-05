/**
 * Dokima's built-in extension. It is passed to main() as an inline extension, so `--no-extensions`
 * and the `extensions` setting cannot switch it off.
 *
 * - Allow-list: every tool call except the read-only tools and Dokima's `add_raw_files` (which writes only
 *   Dokima's own raw.json) is refused, including bash, edit, write, codemode, MCP tools and tools from
 *   other extensions. Calls made from inside another tool (such as codemode scripts) pass through the
 *   same `tool_call` check.
 * - System prompt: Dokima's short prompt, unless the user gave their own (`--system-prompt` or SYSTEM.md).
 * - The project's raw data files (workspace/extension.ts).
 *
 * Known gap: the allow-list trusts tool names. An extension could replace `read` with a tool that writes.
 * The safety sandbox (week 3) is the real protection.
 */

import type { ExtensionFactory } from "../core/extensions/types.ts";
import { DOKIMA_READ_ONLY_TOOLS, DOKIMA_SYSTEM_PROMPT, dokimaToolRefusal } from "./messages.ts";
import { ADD_RAW_FILES_TOOL, registerWorkspace } from "./workspace/extension.ts";

const allowed = new Set([...DOKIMA_READ_ONLY_TOOLS, ADD_RAW_FILES_TOOL]);

export const dokimaExtension: ExtensionFactory = (pi) => {
	pi.on("tool_call", async (event) => {
		if (allowed.has(event.toolName)) return undefined;
		return { block: true, reason: dokimaToolRefusal(event.toolName) };
	});

	pi.on("before_agent_start", async (event) => {
		if (!event.systemPromptOptions.customPrompt) {
			event.systemPromptOptions.customPrompt = DOKIMA_SYSTEM_PROMPT;
		}
		return undefined;
	});

	registerWorkspace(pi);
};
