/**
 * Dokima week 1: /share and /bug never upload. Both are gone from the command list, and calling
 * them anyway shows a plain refusal before anything is exported or sent.
 */

import { describe, expect, it, vi } from "vitest";
import { BUILTIN_SLASH_COMMANDS } from "../../src/core/slash-commands.ts";
import { DOKIMA_NO_BUG_UPLOAD, DOKIMA_NO_SHARE } from "../../src/dokima/messages.ts";
import { reportBug } from "../../src/modes/interactive/bug-report.ts";
import { shareSession } from "../../src/modes/interactive/session-share.ts";

function fakeContext() {
	// Any access other than showError would throw, proving nothing else ran.
	const showError = vi.fn();
	const trap = new Proxy(
		{},
		{
			get() {
				throw new Error("the guard should return before using the session or UI");
			},
		},
	);
	return {
		showError,
		context: {
			session: trap,
			ui: trap,
			editorContainer: trap,
			editor: trap,
			keybindings: trap,
			showStatus: trap,
			showError,
		},
	};
}

describe("uploads are refused", () => {
	it("removes /share and /bug from the command list", () => {
		const names = BUILTIN_SLASH_COMMANDS.map((command) => command.name);
		expect(names).not.toContain("share");
		expect(names).not.toContain("bug");
	});

	it("/share shows the refusal and does nothing else", async () => {
		const { showError, context } = fakeContext();
		await shareSession(context as never);
		expect(showError).toHaveBeenCalledWith(DOKIMA_NO_SHARE);
	});

	it("/bug shows the refusal and does nothing else", async () => {
		const { showError, context } = fakeContext();
		await reportBug(context as never, "hint");
		expect(showError).toHaveBeenCalledWith(DOKIMA_NO_BUG_UPLOAD);
	});
});
