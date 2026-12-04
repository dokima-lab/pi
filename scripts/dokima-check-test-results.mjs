#!/usr/bin/env node
/**
 * Dokima: compare pi's coding-agent test results with the list of tests that fail only because the fork
 * is renamed (they expect a `.pi` folder, a `pi` command or pi's default tools).
 *
 * Usage: node scripts/dokima-check-test-results.mjs <vitest-json-results> <expected-failures.txt>
 *
 * Fails when a test fails that is not on the list, or when no tests ran. Lists tests on the list that now
 * pass, so the list can be trimmed. Lines in the list are `<test file> :: <full test name>`; `#` starts a comment.
 */

import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

const [resultsPath, expectedPath] = process.argv.slice(2);
if (!resultsPath || !expectedPath) {
	console.error("Usage: node scripts/dokima-check-test-results.mjs <vitest-json-results> <expected-failures.txt>");
	process.exit(2);
}

const packageDir = resolve(import.meta.dirname, "../packages/coding-agent");
const results = JSON.parse(readFileSync(resultsPath, "utf8"));
const expected = new Set(
	readFileSync(expectedPath, "utf8")
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line && !line.startsWith("#")),
);

const failed = new Set();
const passed = new Set();
for (const file of results.testResults ?? []) {
	const fileName = relative(packageDir, file.name).split("\\").join("/");
	if ((file.assertionResults ?? []).length === 0 && file.status === "failed") {
		failed.add(`${fileName} :: (file failed to load) ${String(file.message ?? "").split("\n")[0]}`);
	}
	for (const test of file.assertionResults ?? []) {
		const key = `${fileName} :: ${test.fullName}`;
		if (test.status === "failed") failed.add(key);
		if (test.status === "passed") passed.add(key);
	}
}

const unexpected = [...failed].filter((key) => !expected.has(key)).sort();
const fixed = [...expected].filter((key) => passed.has(key)).sort();

console.log(`pi tests: ${passed.size} passed, ${failed.size} failed (${failed.size - unexpected.length} expected).`);
if (fixed.length > 0) {
	console.log(`\n${fixed.length} test(s) on the expected-failures list now pass; remove them from the list:`);
	for (const key of fixed) console.log(`  ${key}`);
}
if (passed.size === 0) {
	console.error("\nNo tests passed: the test run did not work.");
	process.exit(1);
}
if (unexpected.length > 0) {
	console.error(`\n${unexpected.length} unexpected failure(s):`);
	for (const key of unexpected) console.error(`  ${key}`);
	process.exit(1);
}
console.log("No unexpected failures.");
