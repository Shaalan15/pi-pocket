// Regression: forge name-based extensions must go through cert.setExtensions
// (bare assignment skips name→OID normalization → sign() throws "Invalid OID").
import test from "node:test";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { loadOrCreateTls, spkiPin } from "../src/tls.ts";

test("loadOrCreateTls: generates parseable CA+leaf chain with SAN", async () => {
	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "pocket-tls-"));
	const ip = "127.0.0.1";
	const mat = await loadOrCreateTls(dir, [ip]);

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
