// Session JSONL parsing per DESIGN.md / session-format: first line is a header,
// entries form a tree via id/parentId. v1 renders only user|assistant message
// entries, text blocks only (tool entries, thinking blocks and everything else
// are skipped entirely).

import fsp from "node:fs/promises";
import type { Msg } from "./types.ts";

export interface SessionHeader {
	type: "session";
	version: number;
	id: string;
	timestamp: string;
	cwd: string;
	parentSession?: string;
}

export interface JsonlEntry {
	type: string;
	id?: string;
	parentId?: string | null;
	timestamp?: string;
	name?: string; // session_info
	provider?: string; // model_change
	modelId?: string; // model_change
	message?: {
		role?: string;
		content?: unknown; // string | blocks
		timestamp?: number;
	};
	[k: string]: unknown;
}

export interface ParsedSession {
	header: SessionHeader | null;
	entries: JsonlEntry[];
}

function textFromContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	let out = "";
	for (const block of content) {
		if (block && typeof block === "object" && (block as { type?: string }).type === "text") {
			const t = (block as { text?: string }).text;
			if (typeof t === "string") out += (out ? "\n" : "") + t;
		}
	}
	return out;
}

export async function parseSessionFile(file: string): Promise<ParsedSession> {
	return parseSessionText(await fsp.readFile(file, "utf8"));
}

export function parseSessionText(text: string): ParsedSession {
	const lines = text.split("\n").filter((l) => l.trim().length > 0);
	let header: SessionHeader | null = null;
	const entries: JsonlEntry[] = [];
	for (const line of lines) {
		let obj: JsonlEntry;
		try {
			obj = JSON.parse(line);
		} catch {
			continue; // tolerate torn lines
		}
		if (obj && obj.type === "session" && header === null) {
			header = obj as unknown as SessionHeader;
			continue;
		}
		if (obj && typeof obj.type === "string") entries.push(obj);
	}
	return { header, entries };
}

/** Walk from the newest leaf (last entry in file order that nothing cites as
 *  parent) back to the root. Returns leaf→root order. */
export function branchFromLeaf(entries: JsonlEntry[]): JsonlEntry[] {
	const byId = new Map<string, JsonlEntry>();
	for (const e of entries) if (e.id) byId.set(e.id, e);
	const hasChild = new Set<string>();
	for (const e of entries) if (e.parentId) hasChild.add(e.parentId);
	let leaf: JsonlEntry | undefined;
	for (let i = entries.length - 1; i >= 0; i--) {
		const e = entries[i]!;
		if (e.id && !hasChild.has(e.id)) {
			leaf = e;
			break;
		}
	}
	const branch: JsonlEntry[] = [];
	let cur: JsonlEntry | undefined = leaf;
	const guard = new Set<string>();
	while (cur && cur.id && !guard.has(cur.id)) {
		guard.add(cur.id);
		branch.push(cur);
		cur = cur.parentId ? byId.get(cur.parentId) : undefined;
	}
	return branch; // leaf→root, i.e. newest first
}

export function entryToMsg(e: JsonlEntry): Msg | null {
	if (e.type !== "message") return null;
	const role = e.message?.role;
	if (role !== "user" && role !== "assistant") return null;
	const text = textFromContent(e.message?.content);
	let ts = e.timestamp;
	if (!ts && typeof e.message?.timestamp === "number") ts = new Date(e.message.timestamp).toISOString();
	return { entryId: e.id ?? "", ts: ts ?? "", role, text };
}

/** Newest-first branch, filtered to user|assistant text messages; before=<id>
 *  returns only messages older than that tree position; oldest-first output. */
export function branchMessages(
	entries: JsonlEntry[],
	opts: { limit: number; before?: string | null },
): Msg[] {
	const branch = branchFromLeaf(entries).filter((e) => e.type === "message");
	let start = 0;
	if (opts.before) {
		const idx = branch.findIndex((e) => e.id === opts.before);
		if (idx >= 0) start = idx + 1;
	}
	const page = branch.slice(start, start + opts.limit);
	const out: Msg[] = [];
	for (const e of page) {
		const m = entryToMsg(e);
		if (m) out.push(m);
	}
	return out.reverse();
}

/** Latest session_info name and model, for state scan. */
export function sessionMeta(entries: JsonlEntry[]): { name: string | null; model: string | null } {
	let name: string | null = null;
	let model: string | null = null;
	for (const e of entries) {
		if (e.type === "session_info" && typeof e.name === "string") name = e.name;
		if (e.type === "model_change" && typeof e.modelId === "string") model = e.modelId;
	}
	return { name, model };
}
