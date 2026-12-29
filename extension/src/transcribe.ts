// Transcription via transcribe-cpp (same package + GGUF model as pi-voice).
// Model path is READ FROM ~/.pi/agent/pi-voice.json at runtime, never hardcoded.
// Lazy: nothing loads until the first transcribe request. Sequential: busy → 503.

import fsp from "node:fs/promises";
import { piVoiceConfigPath } from "./paths.ts";

export class TranscribeError extends Error {}
export class BusyError extends TranscribeError {}

interface PiVoiceConfig {
	model?: { path?: string };
	transcriptionLanguage?: string;
	backend?: { type?: string };
}

async function loadConfig(): Promise<{ modelPath: string; language: string }> {
	let cfg: PiVoiceConfig;
	try {
		cfg = JSON.parse(await fsp.readFile(piVoiceConfigPath(), "utf8"));
	} catch {
		throw new TranscribeError("pi-voice.json not found/found unreadable — configure pi-voice first");
	}
	const modelPath = cfg.model?.path;
	if (!modelPath) throw new TranscribeError("pi-voice.json has no model.path");
	return { modelPath, language: cfg.transcriptionLanguage ?? "en" };
}

/** Minimal RIFF/WAVE parser: returns mono Float32Array PCM from 16-bit PCM. */
export function parseWavPcm(buf: Buffer): Float32Array {
	if (buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
		throw new TranscribeError("not a RIFF/WAVE file");
	}
	let fmt: { channels: number; sampleRate: number; bits: number } | null = null;
	let data: Buffer | null = null;
	let off = 12;
	while (off + 8 <= buf.length) {
		const id = buf.toString("ascii", off, off + 4);
		const size = buf.readUInt32LE(off + 4);
		const body = buf.subarray(off + 8, off + 8 + Math.min(size, buf.length - off - 8));
		if (id === "fmt ") {
			fmt = { channels: body.readUInt16LE(2), sampleRate: body.readUInt32LE(4), bits: body.readUInt16LE(14) };
			if (body.readUInt16LE(0) !== 1) throw new TranscribeError(`only PCM fmt supported, got ${body.readUInt16LE(0)}`);
		} else if (id === "data") {
			data = body;
		}
		off += 8 + size + (size % 2);
	}
	if (!fmt || !data) throw new TranscribeError("WAVE missing fmt/data");
	if (fmt.channels !== 1) throw new TranscribeError(`mono expected, got ${fmt.channels} channels`);
	if (fmt.bits !== 16) throw new TranscribeError(`PCM16 expected, got ${fmt.bits}-bit`);
	if (fmt.sampleRate !== 16000) throw new TranscribeError(`16 kHz expected, got ${fmt.sampleRate} Hz`);
	const n = Math.floor(data.length / 2);
	const out = new Float32Array(n);
	for (let i = 0; i < n; i++) out[i] = data.readInt16LE(i * 2) / 32768;
	return out;
}

export class Transcriber {
	private model: import("transcribe-cpp").TranscribeModel | null = null;
	private loading: Promise<void> | null = null;
	private busy = false;

	async transcribe(wav: Buffer): Promise<{ text: string }> {
		if (this.busy) throw new BusyError("busy");
		this.busy = true;
		try {
			const { modelPath, language } = await loadConfig();
			if (!this.model) {
				const tc = await import("transcribe-cpp");
				this.model = await tc.TranscribeModel.load(modelPath);
			}
			const pcm = parseWavPcm(wav);
			const res = await this.model.transcribe(pcm, { language });
			return { text: res.text };
		} finally {
			this.busy = false;
		}
	}

	dispose(): void {
		this.model?.dispose();
		this.model = null;
	}
}
