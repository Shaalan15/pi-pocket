// pi-pocket extension entry — loaded by pi via package.json "pi.extensions".
// One bridge per pi process. Every pi session on the machine appears in the
// app's session list; live tail + injection work for sessions this process
// owns, forwarded to the owning process (or served directly) otherwise.
//
// Deviations from DESIGN.md (deliberate, recorded):
// - TLS key is RSA-2048, not ECDSA P-256: node-forge cannot parse EC private
//   keys from disk. SPKI pinning works identically either way.
// - pi.sendUserMessage has no {triggerTurn} option (it always queues/starts a
//   turn); we use {deliverAs:"steer"} when pi is streaming, plain send when idle.
// - Peer→leader internal events go over plain HTTP on loopback (the public
//   HTTPS listener is app-facing only); the leader answers proxy lookups via
//   instances/<pid>.json ports, which point at each peer's loopback server.

import http from "node:http";
import https from "node:https";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext, InputEvent, MessageEndEvent, SessionShutdownEvent, SessionStartEvent } from "@earendil-works/pi-coding-agent";
import qrcode from "qrcode-terminal";
import { defaultStateDir, defaultSessionsRoot, ensureStateDir, readOrCreateToken } from "./paths.ts";
import { isPidAlive, localIpv4s, machineHostname } from "./probe.ts";
import { Election } from "./election.ts";
import { loadOrCreateTls, tlsOptions } from "./tls.ts";
import { WsHub } from "./wshub.ts";
import { Transcriber } from "./transcribe.ts";
import { handleRequest, type ServerDeps } from "./server.ts";
import { assemblePairPayload } from "./pairing.ts";
import { scanSessions } from "./state-scan.ts";
import type { InstanceRecord, Msg, ServerEvent } from "./types.ts";

const LEADER_PORT = Number(process.env.PI_POCKET_PORT || 8443);
const HEARTBEAT_MS = 30_000;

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

export default async function (pi: ExtensionAPI): Promise<void> {
	const stateDir = process.env.PI_POCKET_STATE_DIR || defaultStateDir();
	const sessionsRoot = process.env.PI_POCKET_SESSIONS_ROOT || defaultSessionsRoot();
	await ensureStateDir(stateDir);
	const token = await readOrCreateToken(stateDir);

	const transcriber = new Transcriber();
	const election = new Election({ stateDir, pidAlive: isPidAlive, now: () => Date.now() });

	let selfSessionId: string | null = null;
	let selfCwd = process.cwd();
	let isLeader = false;
	let mainPort = 0; // HTTPS app-facing (leader) or loopback (peer)
	let internalPort = 0; // plain HTTP loopback, all processes
	let hub: WsHub | null = null;
	let internalServer: http.Server | null = null;
	let mainServer: https.Server | null = null;
	let heartbeatTimer: NodeJS.Timeout | null = null;
	let boundCtx: ExtensionContext | null = null;
	let started = false;

	const deps: ServerDeps = {
		token,
		stateDir,
		sessionsRoot,
		pin: () => pinValue,
		isLeader: () => isLeader,
		selfSessionId: () => selfSessionId,
		ownPort: () => (isLeader ? mainPort : internalPort),
		hub: null,
		transcriber,
		election: () => election,
		sendUserMessageLocal: async (text: string) => {
			const idle = boundCtx?.isIdle() ?? true;
			await pi.sendUserMessage(text, idle ? undefined : { deliverAs: "steer" });
			return { delivered: idle ? ("immediate" as const) : ("steer" as const) };
		},
		isIdle: () => boundCtx?.isIdle() ?? true,
	};
	let pinValue = "";

	function listen(server: http.Server | https.Server, port: number, host: string): Promise<number> {
		return new Promise((resolve, reject) => {
			server.once("error", reject);
			server.listen(port, host, () => {
				server.removeAllListeners("error");
				const addr = server.address();
				resolve(typeof addr === "object" && addr ? addr.port : port);
			});
		});
	}

	function forward(event: ServerEvent): void {
		if (!selfSessionId) return;
		if (isLeader && hub) {
			hub.broadcast(selfSessionId, event);
			return;
		}
		void (async () => {
			const leader = await election.readLeader();
			if (!leader || leader.pid === process.pid) return;
			await fetch(`http://127.0.0.1:${leader.port}/internal/events`, {
				method: "POST",
				headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
				body: JSON.stringify({ pid: process.pid, sessionId: selfSessionId, event }),
			}).catch(() => {});
		})();
	}

	async function broadcastState(): Promise<void> {
		if (!isLeader || !hub) return;
		const state = await scanSessions(sessionsRoot, path.join(stateDir, "instances"), machineHostname());
		hub.broadcast("", { type: "state", machine: state.machine, sessions: state.sessions });
	}

	async function startup(ctx: ExtensionContext): Promise<void> {
		if (started) return;
		started = true;
		boundCtx = ctx;
		selfSessionId = ctx.sessionManager?.getSessionId?.() ?? null;
		selfCwd = ctx.cwd;

		// Every process runs a plain-HTTP loopback server (peers: this is their
		// only server; the leader: internal forwarding target). The leader's
		// instance record port must be reachable by proxyToPeer → loopback http.
		internalServer = http.createServer((req, res) => void handleRequest(deps, req, res));
		internalPort = await listen(internalServer, 0, "127.0.0.1");

		const claim = await election.claim(LEADER_PORT);
		isLeader = claim.becameLeader;

		if (isLeader) {
			const tls = await loadOrCreateTls(stateDir, localIpv4s());
			pinValue = tls.pin;
			hub = new WsHub({ token });
			deps.hub = hub;
			mainServer = https.createServer({ ...tlsOptions(tls) }, (req, res) => void handleRequest(deps, req, res));
			hub.attach(mainServer);
			mainPort = await listen(mainServer, LEADER_PORT, "0.0.0.0");
			if (mainPort !== LEADER_PORT) {
				// port race: something else grabbed it — fall back to peer mode for
				// leadership bookkeeping (DESIGN: record the ACTUAL bound port).
				mainPort = internalPort; // app-facing = loopback http for ourselves; the real leader is whoever holds the lock
			}
		}

		const rec: InstanceRecord = {
			pid: process.pid,
			port: internalPort, // loopback http — proxy target for peers; pair url uses mainPort
			sessionId: selfSessionId ?? "",
			cwd: selfCwd,
			startedAt: new Date().toISOString(),
		};
		await election.registerInstance(rec);

		heartbeatTimer = setInterval(() => {
			void (async () => {
				const { changed } = await election.heartbeatTick();
				if (isLeader && changed) await broadcastState();
				if (!isLeader) await election.registerInstance({ ...rec, sessionId: selfSessionId ?? "", port: internalPort });
			})();
		}, HEARTBEAT_MS);
		heartbeatTimer.unref();
	}

	function shutdown(reason: string): void {
		if (!started) return;
		if (heartbeatTimer) clearInterval(heartbeatTimer);
		heartbeatTimer = null;
		void (async () => {
			await election.removeInstance(process.pid);
			hub?.close();
			internalServer?.close();
			mainServer?.close();
			transcriber.dispose();
			hub = null;
			deps.hub = null;
			isLeader = false;
			started = false; // next session_start re-elects
			void reason;
		})();
	}

	// --- pi wiring ---
	pi.on("session_start", async (event: SessionStartEvent, ctx: ExtensionContext) => {
		if (!started) await startup(ctx);
		else {
			boundCtx = ctx;
			selfSessionId = ctx.sessionManager?.getSessionId?.() ?? null;
			void election.registerInstance({ pid: process.pid, port: internalPort, sessionId: selfSessionId ?? "", cwd: ctx.cwd, startedAt: new Date().toISOString() });
			void (event as unknown as { reason?: string });
		}
	});

	pi.on("session_shutdown", async (event: SessionShutdownEvent, ctx: ExtensionContext) => {
		boundCtx = ctx;
		if (event.reason === "quit") shutdown("quit");
		else shutdown(event.reason); // pi tears the extension instance down per session swap; re-arm on next start
	});

	pi.on("input", async (event: InputEvent) => {
		// echo typed/rpc/extension input to the phone as {role:"user"}
		if (event.source === "interactive" || event.source === "rpc" || event.source === "extension") {
			forward({ type: "message", message: { entryId: "", ts: new Date().toISOString(), role: "user", text: event.text } });
		}
		return { action: "continue" as const };
	});

	pi.on("message_end", async (event: MessageEndEvent) => {
		const msg = event.message as unknown as { role?: string; content?: unknown };
		if (msg?.role !== "assistant") return;
		forward({ type: "message", message: { entryId: "", ts: new Date().toISOString(), role: "assistant", text: textFromContent(msg.content) } });
	});

	pi.registerCommand("pocket", {
		description: "Show the pi-pocket pairing QR (leader prints it; peers ask the leader)",
		handler: async (_args: string, ctx: ExtensionContext) => {
			boundCtx = ctx;
			if (!started) await startup(ctx);
			let payload;
			if (isLeader) {
				payload = assemblePairPayload({ primaryIp: localIpv4s()[0] ?? "127.0.0.1", port: mainPort || internalPort, token, pin: pinValue });
			} else {
				const leader = await election.readLeader();
				if (!leader) {
					ctx.ui.notify("pi-pocket: no leader elected yet", "info");
					return;
				}
				const res = await fetch(`http://127.0.0.1:${leader.port}/internal/pair`, { headers: { authorization: `Bearer ${token}` } }).catch(() => null);
				payload = res?.ok ? ((await res.json()) as ReturnType<typeof assemblePairPayload>) : null;
				if (!payload) {
					ctx.ui.notify("pi-pocket: leader /internal/pair failed", "info");
					return;
				}
			}
			const jsonStr = JSON.stringify(payload);
			qrcode.generate(jsonStr, { small: true });
			ctx.ui.notify(`pair JSON: ${jsonStr}`, "info"); // text fallback
		},
	});
}
