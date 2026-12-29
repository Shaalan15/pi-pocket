// Shared wire + internal types for pi-pocket. Keep this module dependency-free.

export interface Msg {
	entryId: string;
	ts: string; // ISO 8601
	role: "user" | "assistant";
	text: string;
}

export interface EventMessage {
	type: "message";
	message: Msg;
}

export interface StateInfo {
	type: "state";
	machine: string;
	sessions: SessionInfo[];
}

export type ServerEvent = EventMessage | StateInfo;

export interface SessionInfo {
	id: string; // session uuid (header id), or file stem fallback
	file: string; // absolute path
	cwd: string;
	name: string | null;
	mtime: string; // ISO
	live: boolean;
	ownedByPid: number | null;
	model: string | null;
}

export interface MachineState {
	machine: string;
	sessions: SessionInfo[];
}

export interface PairPayload {
	v: 1;
	url: string;
	token: string;
	pin: string;
}

export interface LeaderRecord {
	pid: number;
	port: number;
	startedAt: string;
}

export interface InstanceRecord {
	pid: number;
	port: number;
	sessionId: string;
	cwd: string;
	startedAt: string;
}
