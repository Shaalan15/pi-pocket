import test from "node:test";
import assert from "node:assert/strict";
import { parseWavPcm } from "../src/transcribe.ts";

function wav(samples: Int16Array, channels = 1, sampleRate = 16000): Buffer {
	const data = Buffer.alloc(samples.length * 2);
	for (let i = 0; i < samples.length; i++) data.writeInt16LE(samples[i]!, i * 2);
	const h = Buffer.alloc(44);
	h.write("RIFF", 0);
	h.writeUInt32LE(36 + data.length, 4);
	h.write("WAVE", 8);
	h.write("fmt ", 12);
	h.writeUInt32LE(16, 16);
	h.writeUInt16LE(1, 20); // PCM
	h.writeUInt16LE(channels, 22);
	h.writeUInt32LE(sampleRate, 24);
	h.writeUInt32LE((sampleRate * channels * 2), 28);
	h.writeUInt16LE(channels * 2, 32);
	h.writeUInt16LE(16, 34);
	h.write("data", 36);
	h.writeUInt32LE(data.length, 40);
	return Buffer.concat([h, data]);
}

test("parseWavPcm: happy path scales int16→float", () => {
	const input = new Int16Array([0, 16384, -32768, 32767]);
	const out = parseWavPcm(wav(input));
	assert.equal(out.length, 4);
	assert.ok(Math.abs(out[1]! - 0.5) < 1e-3);
	assert.ok(Math.abs(out[2]! + 1.0) < 1e-3);
	assert.ok(out[3]! > 0.99);
});

test("parseWavPcm: rejects wrong layout", () => {
	assert.throws(() => parseWavPcm(Buffer.from("not-a-wav-file")), /RIFF/);
	assert.throws(() => parseWavPcm(wav(new Int16Array([1, 2]), 2, 16000)), /mono/);
	assert.throws(() => parseWavPcm(wav(new Int16Array([1, 2]), 1, 44100)), /16 kHz/);
});

// e2e transcribe against the real pi-voice model is manual (slow on this box):
// echo "hello world" | arecord … ; or run the app mic button.
