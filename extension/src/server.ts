// HTTP router for pi-pocket, served by EVERY instance: on the leader it is
// HTTPS with the local-CA leaf (app connects there); on peers it is plain HTTP
// on 127.0.0.1:0 (leader proxies to peers). Same routes both sides.

import type { IncomingMessage, ServerResponse } from "node:http";
import fsp from "node:fs/promises";
import path from "node:path";
import type { WsHub } from "./wshub.ts";
import type { Transcriber, BusyError } from "./transcribe.ts";
import type { Election } from "./election.ts";
import { scanSessions } from "./state-scan.ts";
import { parseSessionFile, branchMessages } from "./jsonl.ts";
import { assemblePairPayload } from "./pairing.ts";
import { localIpv4s, machineHostname } from "./probe.ts";
import { defaultSessionsRoot } from "./paths.ts";
import type { MachineState, Msg, ServerEvent } from "./types.ts";

export interface ServerDeps {
	token: string;
	stateDir: string;
	sessionsRoot: string;
	isLeader: () => boolean;
	selfSessionId: () => string | null;
	ownPort: () => number;
	pin: () => string;
	hub: WsHub | null; // non-null on the leader
	transcriber: Transcriber;
	election: () => Election | null;
	sendUserMessageLocal: (text: string) => Promise<{ delivered: "immediate" | "steer" }>;
	isIdle: () => boolean;
}

const MAX_BODY = 10 * 1024 * 1024;

export async function handleRequest(deps: ServerDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
	try {
		const url = new URL(req.url ?? "/", "http://localhost");
		const p = url.pathname;

		// --- unauthenticated health/CA ---
		if (req.method === "GET" && p === "/api/v1/ping") {
			return json(res, 200, { ok: true, pid: process.pid, isLeader: deps.isLeader() });
		}
		if (req.method === "GET" && p === "/api/v1/ca-pem") {
			const pem = await fsp.readFile(path.join(deps.stateDir, "ca-cert.pem"), "utf8");
			res.setHeader("content-type", "application/x-pem-file");
			res.end(pem);
			return;
		}

		// --- bearer on everything else ---
		const auth = req.headers["authorization"];
		if (auth !== `Bearer ${deps.token}`) return json(res, 401, { error: "unauthorized" });

		// --- internal (peers → leader, loopback only) ---
		if (p === "/internal/events" && req.method === "POST") {
			const body = (await readJson(req)) as { pid?: number; sessionId?: string; event?: ServerEvent };
			if (body?.event && body.sessionId && deps.hub) deps.hub.broadcast(body.sessionId, body.event);
			return json(res, 202, { ok: true });
		}
		if (p === "/internal/pair" && req.method === "GET" && deps.isLeader()) {
			return json(res, 200, pairPayload(deps));
		}

		// --- proxy: any session-scoped work owned by a peer goes there ---
		const m = /^\/api\/v1\/sessions\/([0-9a-f-]+)\/(messages|transcribe)$/.exec(p);
		if (m) {
			const [, id, kind] = m;
		if (!id || !kind) return json(res, 404, { error: "not-found" });
			const owner = await ownerOf(deps, id);
			if (owner && owner !== process.pid) {
				const port = await deps.election()?.instancePortForPid?.(owner) ?? deps.ownPort();
				if (port && port !== deps.ownPort() && deps.isLeader()) {
					return proxyToPeer(port, p + (url.search || ""), req, res, deps.token);
				}
			}
			if (kind === "messages" && req.method === "GET") return getMessages(deps, id, url, res);
			if (kind === "messages" && req.method === "POST") return postMessages(deps, id, req, res);
			if (kind === "transcribe" && req.method === "POST") return postTranscribe(deps, req, res);
			return json(res, 405, { error: "method-not-allowed" });
		}

		if (req.method === "GET" && (p === "/api/v1/state" || p === "/internal/state")) {
			const state = await scanSessions(deps.sessionsRoot, path.join(deps.stateDir, "instances"), machineHostname());
			if (p === "/internal/state") filterInternal(state, deps);
			return json(res, 200, state);
		}

		return json(res, 404, { error: "not-found" });
	} catch (err) {
		return json(res, 500, { error: String((err as Error)?.message ?? err) });
	}
}

function pairPayload(deps: ServerDeps) {
	const ip = localIpv4s()[0] ?? "127.0.0.1";
	return assemblePairPayload({ primaryIp: ip, port: deps.ownPort(), token: deps.token, pin: deps.pin() });
}

async function ownerOf(deps: ServerDeps, sessionId: string): Promise<number | null> {
	const self = deps.selfSessionId();
	if (self && self === sessionId) return process.pid;
	const rec = await deps.election()?.instanceForSessionId?.(sessionId);
	return rec?.pid ?? null;
}

function filterInternal(state: MachineState, deps: ServerDeps): void {
	const self = deps.selfSessionId();
	state.sessions = state.sessions.filter((s) => s.id === self);
}

async function getMessages(deps: ServerDeps, sessionId: string, url: URL, res: ServerResponse): Promise<void> {
	const file = await fileForSession(deps, sessionId);
	if (!file) return json(res, 404, { error: "session-not-found" });
	const parsed = await parseSessionFile(file);
	const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get("limit")) || 200));
	const before = url.searchParams.get("before");
	const messages = branchMessages(parsed.entries, { limit, before });
	return json(res, 200, { messages });
}

async function fileForSession(deps: ServerDeps, sessionId: string): Promise<string | null> {
	const state = await scanSessions(deps.sessionsRoot, path.join(deps.stateDir, "instances"), "");
	return state.sessions.find((s) => s.id === sessionId)?.file ?? null;
}

async function postMessages(deps: ServerDeps, sessionId: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = (await readJson(req, false)) as { text?: string; source?: string };
	if (!body || typeof body.text !== "string") return json(res, 400, { error: "text required" });
	const live = deps.selfSessionId() === sessionId; // already routed: if not ours we'd have proxied
	if (!live) return json(res, 409, { error: "session-not-live" });
	const r = await deps.sendUserMessageLocal(body.text);
	return json(res, 202, r);
}

async function postTranscribe(deps: ServerDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await readBuffer(req);
	if (!body) return json(res, 413, { error: "too-large" });
	try {
		return json(res, 200, await deps.transcriber.transcribe(body));
	} catch (err) {
		if ((err as Error)?.name === "BusyError" || (err as BusyError)?.message === "busy") return json(res, 503, { error: "busy" });
		return json(res, 500, { error: String((err as Error)?.message ?? err) });
	}
}

async function proxyToPeer(port: number, pathWithQuery: string, req: IncomingMessage, res: ServerResponse, token: string): Promise<void> {
	const body = ["POST", "PUT", "PATCH"].includes(req.method ?? "") ? await readBuffer(req, true) : null;
	try {
		const upstream = await fetch(`http://127.0.0.1:${port}${pathWithQuery}`, {
			method: req.method,
			headers: { authorization: `Bearer ${token}`, "content-type": req.headers["content-type"] ?? "application/json" },
			body: body ? Buffer.from(body) : undefined,
		});
		const text = await upstream.text();
		res.statusCode = upstream.status;
		res.setHeader("content-type", upstream.headers.get("content-type") ?? "application/json");
		res.end(text);
	} catch (err) {
		res.statusCode = 502;
		res.end(JSON.stringify({ error: `proxy-failed: ${String((err as Error)?.message ?? err)}` }));
	}
}

async function readJson(req: IncomingMessage, allowEmpty = true): Promise<unknown> {
	const buf = (await readBuffer(req)) ?? "";
	if (!buf) return allowEmpty ? null : {};
	return JSON.parse(buf.toString("utf8"));
}

async function readBuffer(req: IncomingMessage, allowOver = false): Promise<Buffer | null> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const c of req) {
		size += (c as Buffer).length;
		if (size > MAX_BODY) return allowOver ? Buffer.concat(chunks) : null;
		chunks.push(c as Buffer);
	}
	return Buffer.concat(chunks);
}

function json(res: ServerResponse, code: number, obj: unknown): void {
	res.statusCode = code;
	res.setHeader("content-type", "application/json");
	res.end(JSON.stringify(obj));
}

export function jsonBodyText(obj: { messages: Msg[] }): string {
	return JSON.stringify(obj);
}
