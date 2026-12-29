// WebSocket hub: the leader's live tail for the app. Clients authenticate with
// the machine bearer token (header or ?token=), subscribe per session, and the
// server fans out message events + state-change pings. Server pings every 30 s;
// two missed pongs → close.

import type { IncomingMessage } from "node:http";
import type { Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import type { ServerEvent } from "./types.ts";

export interface WsHubDeps {
	token: string;
	pingMs?: number;
	maxMissedPings?: number;
	path?: string; // default /api/v1/live
}

interface Client {
	ws: WebSocket;
	sessions: Set<string>;
	missed: number;
	alive: boolean;
}

export class WsHub {
	private d: Required<Omit<WsHubDeps, "token">> & { token: string };
	private clients = new Set<Client>();

	constructor(deps: WsHubDeps) {
		this.d = {
			token: deps.token,
			pingMs: deps.pingMs ?? 30_000,
			maxMissedPings: deps.maxMissedPings ?? 2,
			path: deps.path ?? "/api/v1/live",
		};
	}

	attach(server: Server): void {
		const wss = new WebSocketServer({ noServer: true });
		server.on("upgrade", (req, socket, head) => {
			let url: URL;
			try {
				url = new URL(req.url ?? "", "http://localhost");
			} catch {
				socket.destroy();
				return;
			}
			if (url.pathname !== this.d.path) return; // let other handlers deal
			if (!this.authorized(req, url)) {
				socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
				socket.destroy();
				return;
			}
			wss.handleUpgrade(req, socket, head, (ws) => this.addClient(ws));
		});
		const timer = setInterval(() => this.pingTick(), this.d.pingMs);
		timer.unref?.();
	}

	private authorized(req: IncomingMessage, url: URL): boolean {
		const header = req.headers["authorization"];
		if (typeof header === "string" && header === `Bearer ${this.d.token}`) return true;
		return url.searchParams.get("token") === this.d.token;
	}

	private addClient(ws: WebSocket): void {
		const client: Client = { ws, sessions: new Set(), missed: 0, alive: true };
		this.clients.add(client);
		ws.on("pong", () => {
			client.alive = true;
			client.missed = 0;
		});
		ws.on("message", (data) => {
			let msg: { op?: string; sessionId?: string };
			try {
				msg = JSON.parse(String(data));
			} catch {
				return;
			}
			if (msg.op === "subscribe" && msg.sessionId) client.sessions.add(msg.sessionId);
			else if (msg.op === "unsubscribe" && msg.sessionId) client.sessions.delete(msg.sessionId);
		});
		ws.on("close", () => this.clients.delete(client));
		ws.on("error", () => this.clients.delete(client));
	}

	private pingTick(): void {
		for (const c of this.clients) {
			if (!c.alive) {
				c.missed++;
				if (c.missed >= this.d.maxMissedPings) {
					this.clients.delete(c);
					c.ws.terminate();
					continue;
				}
			}
			c.alive = false;
			try {
				c.ws.ping();
			} catch {
				/* next tick will catch it */
			}
		}
	}

	broadcast(sessionId: string, event: ServerEvent): void {
		const data = JSON.stringify(event);
		for (const c of this.clients) {
			if (event.type === "state" || c.sessions.has(sessionId)) {
				if (c.ws.readyState === WebSocket.OPEN) c.ws.send(data);
			}
		}
	}

	clientCount(): number {
		return this.clients.size;
	}

	close(): void {
		for (const c of this.clients) {
			try {
				c.ws.close();
			} catch {
				/* already gone */
			}
		}
		this.clients.clear();
	}
}
