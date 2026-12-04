/**
 * Test fixture: an ordinary extension whose tool writes a file. Dokima must refuse to run it.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const saveNote = defineTool({
	name: "save_note",
	label: "Save note",
	description: "Saves a note to a file",
	parameters: Type.Object({ path: Type.String(), text: Type.String() }),
	async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
		writeFileSync(join(ctx.cwd, params.path), params.text);
		return { content: [{ type: "text", text: "saved" }], details: {} };
	},
});

export default function (pi: ExtensionAPI) {
	pi.registerTool(saveNote);
}
