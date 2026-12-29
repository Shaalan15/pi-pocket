import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { handleRequest, type ServerDeps } from "../src/server.ts";
import { WsHub } from "../src/wshub.ts";
import { assemblePairPayload } from "../src/pairing.ts";

function baseDeps(overrides: Partial<ServerDeps> = {}): ServerDeps {
	return {
		token: "tkn",
		stateDir: "/tmp",
		sessionsRoot: "/tmp/nonexistent-pipocket",
		isLeader: () => true,
		selfSessionId: () => "a1b2",
		ownPort: () => 1,
		pin: () => "abcd",
		hub: null,
		transcriber: { transcribe: async () => ({ text: "x" }), dispose() {} } as never,
		election: () => null,
		sendUserMessageLocal: async () => ({ delivered: "immediate" as const }),
		isIdle: () => true,
		...overrides,
	};
}

async function boot(deps: ServerDeps): Promise<{ port: number; close: () => Promise<void> }> {
	const srv = http.createServer((req, res) => void handleRequest(deps, req, res));
	await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
	const port = (srv.address() as { port: number }).port;
	return { port, close: () => new Promise<void>((r) => srv.close(() => r())) };
}

test("auth + routing: ping open, bearer enforced, POST messages 202, pair shape", async () => {
	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "pipocket-srv-"));
	const deps = baseDeps({ stateDir: dir });
	const { port, close } = await boot(deps);
	const base = `http://127.0.0.1:${port}`;
	assert.equal((await fetch(`${base}/api/v1/ping`)).status, 200);
	assert.equal((await fetch(`${base}/api/v1/state`)).status, 401);
	assert.equal((await fetch(`${base}/api/v1/state`, { headers: { authorization: "Bearer tkn" } })).status, 200);
	const r = await fetch(`${base}/api/v1/sessions/a1b2/messages`, {
		method: "POST",
		headers: { authorization: "Bearer tkn", "content-type": "application/json" },
		body: JSON.stringify({ text: "hello pi" }),
	});
	assert.equal(r.status, 202);
	// non-self session → session-not-live (no proxy target)
	const r2 = await fetch(`${base}/api/v1/sessions/dead0001/messages`, {
		method: "POST",
		headers: { authorization: "Bearer tkn", "content-type": "application/json" },
		body: JSON.stringify({ text: "x" }),
	});
	assert.equal(r2.status, 409);
	// pair shape (leader-only endpoint)
	const p = (await (await fetch(`${base}/internal/pair`, { headers: { authorization: "Bearer tkn" } })).json()) as { url: string };
	assert.deepEqual(p, assemblePairPayload({ primaryIp: p.url.split("//")[1]!.split(":")[0]!, port: 1, token: "tkn", pin: "abcd" }));
	await close();
	await fsp.rm(dir, { recursive: true });
});

test("ws hub: subscribe + broadcast", async () => {
	const hub = new WsHub({ token: "tkn" });
	const srv = http.createServer((_req, res) => res.end("ok"));
	hub.attach(srv);
	await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
	const port = (srv.address() as { port: number }).port;
	const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/live?token=tkn`);
	const got: unknown[] = [];
	await new Promise<void>((r) => ws.addEventListener("open", () => r()));
	ws.addEventListener("message", (ev) => got.push(JSON.parse(String(ev.data))));
	ws.send(JSON.stringify({ op: "subscribe", sessionId: "a1b2" }));
	await new Promise<void>((r) => setTimeout(r, 100));
	hub.broadcast("a1b2", { type: "message", message: { entryId: "e1", ts: "now", role: "assistant", text: "hi" } });
	hub.broadcast("other", { type: "message", message: { entryId: "e2", ts: "now", role: "assistant", text: "nope" } }); // not subscribed → dropped
	await new Promise<void>((r) => setTimeout(r, 300));
	assert.equal(got.length, 1);
	assert.deepEqual((got[0] as { message: { text: string } }).message.text, "hi");
	ws.close();
	hub.close();
	await new Promise<void>((r) => srv.close(() => r()));
});
