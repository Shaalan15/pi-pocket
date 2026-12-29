import test from "node:test";
import assert from "node:assert/strict";
import { parseSessionText, branchFromLeaf, branchMessages, entryToMsg } from "../src/jsonl.ts";

const HEAD = JSON.stringify({ type: "session", version: 3, id: "sess-1", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/proj" });

function line(obj: unknown): string {
	return JSON.stringify(obj);
}

// Tree: a→b→c (branch1), a→b→d (branch2 leaf). Newest = branch2 (d last).
const FIXTURE = [
	HEAD,
	line({ type: "message", id: "a", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: "first" } }),
	line({ type: "message", id: "b", parentId: "a", timestamp: "2026-01-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "reply" }] } }),
	line({ type: "message", id: "c", parentId: "b", timestamp: "2026-01-01T00:00:03.000Z", message: { role: "user", content: "abandoned branch" } }),
	line({ type: "message", id: "d", parentId: "b", timestamp: "2026-01-01T00:00:04.000Z", message: { role: "toolResult", content: "skipped" } }),
	line({ type: "message", id: "e", parentId: "d", timestamp: "2026-01-01T00:00:05.000Z", message: { role: "assistant", content: "current leaf" } }),
	line({ type: "session_info", id: "f", parentId: "e", name: "my-session" }),
];

test("parse: header + entries split", async () => {
	const p = parseSessionText(FIXTURE.join("\n"));
	assert.equal(p.header?.id, "sess-1");
	assert.equal(p.entries[0]?.id, "a");
});

test("branchFromLeaf: newest leaf wins, tool entries included structurally", async () => {
	const p = parseSessionText(FIXTURE.join("\n"));
	const ids = branchFromLeaf(p.entries).map((e) => e.id);
	assert.deepEqual(ids, ["f", "e", "d", "b", "a"]); // leaf→root, newest leaf = f (nothing cites f)
});

test("branchMessages: text-only user|assistant, oldest-first", async () => {
	const p = parseSessionText(FIXTURE.join("\n"));
	const msgs = branchMessages(p.entries, { limit: 10 });
	assert.deepEqual(msgs.map((m) => [m.role, m.text]), [
		["user", "first"],
		["assistant", "reply"],
		["assistant", "current leaf"], // d is toolResult → skipped; entryToMsg keeps role text anyway? it returns role toolResult → filtered
	]);
	// d role toolResult → excluded by entryToMsg filter (only user|assistant)
});

test("branchMessages: before= pagination", async () => {
	const p = parseSessionText(FIXTURE.join("\n"));
	const all = branchMessages(p.entries, { limit: 10 });
	const beforeB = branchMessages(p.entries, { limit: 10, before: "b" });
	assert.ok(all.length > beforeB.length);
	assert.equal(beforeB[0]?.entryId, "a"); // a is before b in tree order
});

test("entryToMsg: content blocks join with newline", async () => {
	const m = entryToMsg({ type: "message", id: "x", message: { role: "assistant", content: [{ type: "text", text: "one" }, { type: "thinking", text: "skip" }, { type: "text", text: "two" }] } });
	assert.equal(m?.text, "one\ntwo");
});
