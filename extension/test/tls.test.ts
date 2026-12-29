// Regression: forge name-based extensions must go through cert.setExtensions
// (bare assignment skips name→OID normalization → sign() throws "Invalid OID").
import test from "node:test";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { loadOrCreateTls, spkiPin } from "../src/tls.ts";

// --- minimal strict-DER assertions (mirror what BoringSSL enforces) ---
function pemToDer(pem: string): Buffer {
	const body = pem.split(/-----BEGIN CERTIFICATE-----/)[1]!.split(/-----END CERTIFICATE-----/)[0]!;
	return Buffer.from(body.replace(/\s+/g, ""), "base64");
}
function tlv(buf: Buffer, off: number): { tag: number; val: number; end: number } {
	const tag = buf[off]!;
	off++;
	let len = buf[off]!;
	off++;
	if (len & 0x80) {
		const n = len & 0x7f;
		len = buf.subarray(off, off + n).reduce((a, b) => a * 256 + b, 0);
		off += n;
	}
	return { tag, val: off, end: off + len };
}
function assertStrictDer(pem: string): void {
	const der = pemToDer(pem);
	const cert = tlv(der, 0); // SEQUENCE
	const tbs = tlv(der, cert.val); // TBSCertificate SEQUENCE
	let off = tbs.val;
	const v = tlv(der, off); // [0] EXPLICIT version
	assert.equal(v.tag, 0xa0);
	const vi = tlv(der, v.val);
	assert.equal(vi.tag, 0x02);
	assert.equal(der.subarray(vi.val, vi.end).toString("hex"), "02", "version must encode v3 as INTEGER 2");
	off = v.end;
	const s = tlv(der, off); // serialNumber INTEGER
	assert.equal(s.tag, 0x02);
	const sb = der.subarray(s.val, s.end);
	assert.ok(sb[0]! < 0x80, "serial must be non-negative for strict parsers");
}

test("loadOrCreateTls: generates parseable CA+leaf chain with SAN", async () => {
	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "pocket-tls-"));
	const ip = "127.0.0.1";
	const mat = await loadOrCreateTls(dir, [ip]);

	// Strict-DER guards (BoringSSL/Conscrypt reject what OpenSSL/node tolerate):
	// version INTEGER must be 02 (v3), serial must be non-negative, extensions present.
	for (const pem of [mat.caCertPem, mat.leafCertPem]) assertStrictDer(pem);
	// Java's CertificateFactory agrees on this box; keep the pure-JS check as the
	// portable bar (see test note).

	const ca = new crypto.X509Certificate(mat.caCertPem);
	const leaf = new crypto.X509Certificate(mat.leafCertPem);
	assert.ok(ca.checkPrivateKey(crypto.createPrivateKey(mat.caKeyPem)));
	assert.ok(leaf.checkPrivateKey(crypto.createPrivateKey(mat.leafKeyPem)));
	// Strict-DER (Conscrypt) guard: positive, minimally-encoded serial INTEGER.
	assert.match(ca.serialNumber, /^[0-7][0-9A-Fa-f]+$/);
	assert.match(leaf.serialNumber, /^[0-7][0-9A-Fa-f]+$/);
	assert.ok(leaf.checkIssued(ca), "leaf issued by CA");
	assert.ok(leaf.subjectAltName?.includes(ip), `SAN contains ${ip}`);
	assert.equal(spkiPin(mat.caCertPem), crypto.createHash("sha256").update(ca.publicKey.export({ type: "spki", format: "der" })).digest("hex"));

	// Idempotent: second call reads existing files, same pin.
	const again = await loadOrCreateTls(dir, [ip]);
	assert.equal(again.caCertPem, mat.caCertPem);
	assert.equal(again.pin, mat.pin);

	// Interface-set change regenerates the leaf (sanMatches → needLeaf).
	const changed = await loadOrCreateTls(dir, [ip, "10.0.0.5"]);
	assert.notEqual(changed.leafCertPem, mat.leafCertPem);
	assert.ok(new crypto.X509Certificate(changed.leafCertPem).subjectAltName?.includes("10.0.0.5"));

	await fsp.rm(dir, { recursive: true, force: true });
});

test("real TLS handshake: server with generated material, client trusts stored CA", async () => {
	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "pocket-tls-"));
	const mat = await loadOrCreateTls(dir, ["127.0.0.1"]);
	const https = await import("node:https");
	const server = https.createServer({ key: mat.leafKeyPem, cert: mat.leafCertPem }, (_req, res) => res.end("pong"));
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const port = (server.address() as { port: number }).port;
	const body = await new Promise<string>((resolve, reject) => {
		https
			.get({ host: "127.0.0.1", port, path: "/", ca: mat.caCertPem }, (res) => {
				let d = "";
				res.on("data", (c) => (d += c));
				res.on("end", () => resolve(d));
			})
			.on("error", reject);
	});
	server.close();
	await fsp.rm(dir, { recursive: true, force: true });
	assert.equal(body, "pong");
});
