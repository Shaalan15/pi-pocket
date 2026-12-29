// State-dir layout (DESIGN.md): ~/.pi/agent/pi-pocket/, 0700, files 0600.

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export function defaultStateDir(): string {
	return path.join(os.homedir(), ".pi", "agent", "pi-pocket");
}

export function defaultSessionsRoot(): string {
	return path.join(os.homedir(), ".pi", "agent", "sessions");
}

export function piVoiceConfigPath(): string {
	return path.join(os.homedir(), ".pi", "agent", "pi-voice.json");
}

export async function ensureStateDir(dir: string): Promise<void> {
	await fsp.mkdir(dir, { mode: 0o700, recursive: true });
	await fsp.chmod(dir, 0o700);
}

export async function writeFile0600(file: string, data: string | Buffer): Promise<void> {
	await fsp.mkdir(path.dirname(file), { recursive: true });
	await fsp.writeFile(file, data, { mode: 0o600 });
	// mkdir recursive mode is umask-dependent; enforce 0600 explicitly.
	try {
		await fsp.chmod(file, 0o600);
	} catch {
		/* best effort */
	}
}

export async function readOrCreateToken(dir: string): Promise<string> {
	const file = path.join(dir, "token");
	let raw: string | null = null;
	try {
		raw = await fsp.readFile(file, "utf8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
	}
	if (raw !== null) return raw.trim();
	const token = crypto.randomBytes(32).toString("base64url");
	try {
		await fsp.writeFile(file, token + "\n", { flag: "wx", mode: 0o600 });
		return token;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "EEXIST") {
			// Another instance won the race; use its token.
			return (await fsp.readFile(file, "utf8")).trim();
		}
		throw err;
	}
}

export function fsSyncExists(file: string): boolean {
	try {
		fs.accessSync(file, fs.constants.R_OK);
		return true;
	} catch {
		return false;
	}
}
