/**
 * Dokima's entry point, called by src/cli.ts instead of pi's main().
 *
 * 1. `--version` and `update` are answered here, without any network access.
 * 2. Before a session starts, ripgrep and fd are found or downloaded from their GitHub releases
 *    (pi's own downloader; never pi.dev), through the user's `httpProxy` setting if there is one.
 * 3. Offline mode is switched on, which stops pi's version check and model catalogue calls to pi.dev.
 * 4. pi's main() starts with Dokima's extension built in.
 */

import { applyAgentDirArg } from "../cli/agent-dir-arg.ts";
import { parseArgs } from "../cli/args.ts";
import { getAgentDir } from "../config.ts";
import { applyHttpProxySettings, configureHttpDispatcher } from "../core/http-dispatcher.ts";
import { SettingsManager } from "../core/settings-manager.ts";
import { main } from "../main.ts";
import { ensureTool } from "../utils/tools-manager.ts";
import { dokimaExtension } from "./extension.ts";
import { DOKIMA_UPDATE_MESSAGE, dokimaToolMissing, dokimaVersionLine } from "./messages.ts";

/** pi's subcommands. They do not start a session, so they do not need ripgrep or fd. */
const SUBCOMMANDS = new Set(["auth", "config", "install", "list", "mcp", "remove", "uninstall", "update"]);

const SEARCH_TOOLS = [
	{ tool: "rg", name: "ripgrep", packages: { brew: "ripgrep", winget: "BurntSushi.ripgrep.MSVC", apt: "ripgrep" } },
	{ tool: "fd", name: "fd", packages: { brew: "fd", winget: "sharkdp.fd", apt: "fd-find" } },
] as const;

function isOfflineRequested(args: string[]): boolean {
	const value = process.env.PI_OFFLINE?.toLowerCase();
	return args.includes("--offline") || value === "1" || value === "true" || value === "yes";
}

async function ensureSearchTools(): Promise<void> {
	// main() applies the httpProxy setting later; the download needs it now. Proxy variables already work.
	try {
		const settings = SettingsManager.create(process.cwd(), getAgentDir(), { projectTrusted: false });
		applyHttpProxySettings(settings.getGlobalSettings().httpProxy);
		configureHttpDispatcher();
	} catch {
		// No readable settings or working directory: main() reports that in plain words.
	}
	for (const { tool, name, packages } of SEARCH_TOOLS) {
		const path = await ensureTool(tool, (status) => {
			if (status.type === "info") console.error(status.message);
		});
		if (!path) console.error(dokimaToolMissing(name, packages));
	}
}

export async function startDokima(args: string[]): Promise<void> {
	// --agent-dir decides where downloaded tools go, so apply it first. main() applies it again (harmless).
	const agentDirArg = applyAgentDirArg(args);
	const rest = agentDirArg.kind === "ok" ? agentDirArg.args : args;
	const parsed = parseArgs(rest);

	if (parsed.version) {
		console.log(dokimaVersionLine());
		return;
	}
	if (rest[0] === "update") {
		console.error(DOKIMA_UPDATE_MESSAGE);
		process.exitCode = 1;
		return;
	}

	const startsSession =
		agentDirArg.kind === "ok" &&
		!SUBCOMMANDS.has(rest[0] ?? "") &&
		!parsed.help &&
		parsed.listModels === undefined &&
		parsed.export === undefined;
	if (startsSession && !isOfflineRequested(rest)) {
		await ensureSearchTools();
	}

	process.env.PI_OFFLINE = "1";
	await main(args, { extensionFactories: [{ name: "dokima", factory: dokimaExtension, hidden: true }] });
}
