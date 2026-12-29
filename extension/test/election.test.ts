import test from "node:test";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Election } from "../src/election.ts";
import { assemblePairPayload } from "../src/pairing.ts";

async function tmpState(): Promise<string> {
	return fsp.mkdtemp(path.join(os.tmpdir(), "pipocket-test-"));
}

function fakePidAlive(): (pid: number) => boolean {
	const alive = new Set<number>([process.pid]);
	return (pid) => alive.has(pid);
}

test("election: first claim wins, second defers", async () => {
	const dir = await tmpState();
	const alive = fakePidAlive();
	const a = new Election({ stateDir: dir, pidAlive: alive, now: () => Date.now() });
	const b = new Election({ stateDir: dir, pidAlive: alive, now: () => Date.now() });
	const ra = await a.claim(8443);
	const rb = await b.claim(8443);
	assert.equal(ra.becameLeader, true);
	assert.equal(rb.becameLeader, false);
	assert.equal(rb.leader?.pid, process.pid); // both fakes are this process; lock content = a's record
	await fsp.rm(dir, { recursive: true });
});

test("election: takeover when leader pid dead", async () => {
	const dir = await tmpState();
	const leaderPid = 999_999; // certainly dead
	const alive = fakePidAlive();
	const a = new Election({ stateDir: dir, pidAlive: alive, now: () => Date.now() });
	await a.claim(8443);
	// forge a leader.lock from a dead pid
	await fsp.writeFile(path.join(dir, "leader.lock"), JSON.stringify({ pid: leaderPid, port: 8443, startedAt: new Date().toISOString() }), { mode: 0o600 });
	const b = new Election({ stateDir: dir, pidAlive: () => false, now: () => Date.now() }); // everything dead → stale path
	// heartbeat stale: set mtime old
	const lock = path.join(dir, "leader.lock");
	await fsp.writeFile(lock, JSON.stringify({ pid: leaderPid, port: 8443, startedAt: new Date(Date.now() - 120_000).toISOString() }), { mode: 0o600 });
	const hb = path.join(dir, "leader.json");
	const rb = await b.claim(8443);
	void hb;
	assert.equal(rb.becameLeader, true); // dead pid → takeover
	await fsp.rm(dir, { recursive: true });
});

test("election: prune dead instances + lookup helpers", async () => {
	const dir = await tmpState();
	const alive = fakePidAlive();
	const e = new Election({ stateDir: dir, pidAlive: alive, now: () => Date.now() });
	await e.registerInstance({ pid: 111, port: 1, sessionId: "s1", cwd: "/x", startedAt: new Date().toISOString() });
	await e.registerInstance({ pid: process.pid, port: 2, sessionId: "s2", cwd: "/y", startedAt: new Date().toISOString() });
	let list = await e.listInstances();
	assert.equal(list.length, 2);
	const { pruned, changed } = await e.heartbeatTick();
	assert.deepEqual(pruned, [111]);
	assert.equal(changed, true);
	list = await e.listInstances();
	assert.equal(list.length, 1);
	assert.equal(await e.instancePortForPid(process.pid), 2);
	assert.equal((await e.instanceForSessionId("s2"))?.cwd, "/y");
	assert.equal(await e.instanceForSessionId("nope"), null);
	await fsp.rm(dir, { recursive: true });
});

test("pairing: QR payload shape", () => {
	const p = assemblePairPayload({ primaryIp: "192.168.1.50", port: 8443, token: "abc123", pin: "deadbeef" });
	assert.deepEqual(p, { v: 1, url: "https://192.168.1.50:8443", token: "abc123", pin: "deadbeef" });
});
