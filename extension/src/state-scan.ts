// Disk scan of session JSONL files, joined with the live-instance registry.
// Any instance can scan (files are machine-global); live info comes from
// instances/*.json + the calling instance's own session.

import fsp from "node:fs/promises";
import path from "node:path";
import { parseSessionText, sessionMeta } from "./jsonl.ts";
export { sessionMeta };
import type { InstanceRecord, MachineState, SessionInfo } from "./types.ts";

export async function readInstanceRecords(instancesDir: string): Promise<InstanceRecord[]> {
	let names: string[];
	try {
		names = await fsp.readdir(instancesDir);
	} catch {
		return [];
	}
	const out: InstanceRecord[] = [];
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		try {
			out.push(JSON.parse(await fsp.readFile(path.join(instancesDir, name), "utf8")));
		} catch {
			/* torn file, skip */
		}
	}
	return out;
}

export async function scanSessions(
	sessionsRoot: string,
	instancesDir: string,
	machine: string,
	self?: { sessionId: string; instance: InstanceRecord | null },
): Promise<MachineState> {
	const files: string[] = [];
	async function walk(dir: string): Promise<void> {
		let entries: Awaited<ReturnType<typeof fsp.readdir>>;
		try {
			entries = await fsp.readdir(dir, { withFileTypes: true }) as unknown as Awaited<ReturnType<typeof fsp.readdir>>;
		} catch {
			return;
		}
		for (const e of entries as unknown as { name: string; isDirectory(): boolean }[]) {
			const full = path.join(dir, e.name);
			if (e.isDirectory()) await walk(full);
			else if (e.name.endsWith(".jsonl")) files.push(full);
		}
	}
	await walk(sessionsRoot);

	const live = new Map<string, number>(); // sessionId -> pid
	for (const inst of await readInstanceRecords(instancesDir)) live.set(inst.sessionId, inst.pid);
	if (self?.instance) live.set(self.sessionId, self.instance.pid);

	const sessions: SessionInfo[] = [];
	for (const file of files) {
		let st;
		try {
			st = await fsp.stat(file);
		} catch {
			continue;
		}
		const { header, entries } = await parseSessionTextSafe(file);
		const meta = sessionMeta(entries);
		const id = header?.id ?? path.basename(file, ".jsonl");
		sessions.push({
			id,
			file,
			cwd: header?.cwd ?? "",
			name: meta.name,
			mtime: st.mtime.toISOString(),
			live: live.has(id),
			ownedByPid: live.get(id) ?? null,
			model: meta.model,
		});
	}
	sessions.sort((a, b) => (a.mtime < b.mtime ? 1 : a.mtime > b.mtime ? -1 : 0));
	return { machine, sessions };
}

async function parseSessionTextSafe(file: string) {
	return parseSessionText(await fsp.readFile(file, "utf8"));
}
