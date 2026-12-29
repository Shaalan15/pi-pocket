// Leader election via state-dir files (DESIGN.md): O_EXCL lock, heartbeat
// files, pid-alive pruning, takeover of dead leaders.

import fsp from "node:fs/promises";
import path from "node:path";
import { ensureStateDir, writeFile0600 } from "./paths.ts";
import type { InstanceRecord, LeaderRecord } from "./types.ts";

export interface ElectionDeps {
	stateDir: string;
	pidAlive: (pid: number) => boolean;
	now: () => number; // ms epoch
	heartbeatMs?: number; // default 30_000
	staleMs?: number; // default 90_000
}

export class Election {
	private d: ElectionDeps;
	constructor(deps: ElectionDeps) {
		this.d = deps;
	}

	private lockPath(): string {
		return path.join(this.d.stateDir, "leader.lock");
	}
	private leaderJsonPath(): string {
		return path.join(this.d.stateDir, "leader.json");
	}
	private instancesDir(): string {
		return path.join(this.d.stateDir, "instances");
	}

	/** Try to become leader. Returns the current leader record (self if we
	 *  won the race, null if state is unclear). */
	async claim(port: number): Promise<{ leader: LeaderRecord | null; becameLeader: boolean }> {
		await ensureStateDir(this.d.stateDir);
		const rec: LeaderRecord = { pid: process.pid, port, startedAt: new Date(this.d.now()).toISOString() };
		try {
			await fsp.writeFile(this.lockPath(), JSON.stringify(rec) + "\n", { flag: "wx", mode: 0o600 });
			await this.writeLeaderJson(rec);
			return { leader: rec, becameLeader: true };
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
		}
		const cur = await this.readLeader();
		if (!cur || !this.d.pidAlive(cur.pid) || await this.heartbeatStale()) {
			// Takeover. Small TOCTOU window accepted (DESIGN.md); double-check after.
			await fsp.rm(this.lockPath(), { force: true });
			await fsp.rm(this.leaderJsonPath(), { force: true });
			try {
				await fsp.writeFile(this.lockPath(), JSON.stringify(rec) + "\n", { flag: "wx", mode: 0o600 });
				await this.writeLeaderJson(rec);
				return { leader: rec, becameLeader: true };
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code === "EEXIST") return { leader: await this.readLeader(), becameLeader: false };
				throw err;
			}
		}
		return { leader: cur, becameLeader: false };
	}

	async isLeaderSelf(): Promise<boolean> {
		const cur = await this.readLeader();
		return !!cur && cur.pid === process.pid;
	}

	/** Leader call: heartbeat own record (mtime = heartbeat) and prune dead instances.
	 *  Returns the pruned pids and whether the live set changed. */
	async heartbeatTick(): Promise<{ pruned: number[]; changed: boolean }> {
		const before = new Set((await this.listInstances()).map((r) => r.pid));
		const pruned: number[] = [];
		for (const pid of before) {
			if (!this.d.pidAlive(pid)) {
				await fsp.rm(path.join(this.instancesDir(), `${pid}.json`), { force: true });
				pruned.push(pid);
			}
		}
		if (await this.isLeaderSelf()) {
			const cur = await this.readLeader();
			if (cur) await this.writeLeaderJson(cur);
		}
		return { pruned, changed: pruned.length > 0 };
	}

	private async heartbeatStale(): Promise<boolean> {
		try {
			const st = await fsp.stat(this.leaderJsonPath());
			return this.d.now() - st.mtimeMs > (this.d.staleMs ?? 90_000);
		} catch {
			return false; // no heartbeat file yet but lock held and pid alive: wait
		}
	}

	async listInstances(): Promise<InstanceRecord[]> {
		const dir = this.instancesDir();
		let names: string[] = [];
		try {
			names = await fsp.readdir(dir);
		} catch {
			return [];
		}
		const out: InstanceRecord[] = [];
		for (const name of names) {
			if (!name.endsWith(".json")) continue;
			const rec = await this.readInstance(path.join(dir, name));
			if (rec) out.push(rec);
		}
		return out;
	}

	async readLeader(): Promise<LeaderRecord | null> {
		try {
			return JSON.parse(await fsp.readFile(this.lockPath(), "utf8"));
		} catch {
			return null;
		}
	}

	private async readInstance(file: string): Promise<InstanceRecord | null> {
		try {
			return JSON.parse(await fsp.readFile(file, "utf8"));
		} catch {
			return null;
		}
	}

	async instanceForSessionId(sessionId: string): Promise<InstanceRecord | null> {
		return (await this.listInstances()).find((r) => r.sessionId === sessionId) ?? null;
	}

	async instancePortForPid(pid: number): Promise<number | null> {
		return (await this.listInstances()).find((r) => r.pid === pid)?.port ?? null;
	}

	async registerInstance(rec: InstanceRecord): Promise<void> {
		await writeFile0600(path.join(this.instancesDir(), `${rec.pid}.json`), JSON.stringify(rec) + "\n");
	}

	async removeInstance(pid: number): Promise<void> {
		await fsp.rm(path.join(this.instancesDir(), `${pid}.json`), { force: true });
	}

	private async writeLeaderJson(rec: LeaderRecord): Promise<void> {
		await writeFile0600(this.leaderJsonPath(), JSON.stringify(rec) + "\n");
	}
}
