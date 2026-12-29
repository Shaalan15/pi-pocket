// Local CA + server leaf via node-forge.
// DEVIATION from DESIGN.md: RSA-2048 instead of ECDSA P-256 — node-forge
// cannot parse EC private keys, so EC keys would have to be kept only in
// forge's in-memory form and re-derived every startup. RSA round-trips
// through PEM cleanly. Verified end-to-end (real TLS handshake).

import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import forge from "node-forge";
import { writeFile0600 } from "./paths.ts";

const years = (d: Date, n: number) => new Date(d.getFullYear() + n, d.getMonth(), d.getDate());
const days = (d: Date, n: number) => new Date(d.getTime() + n * 86400_000);

export interface TlsMaterial {
	caKeyPem: string;
	caCertPem: string;
	leafKeyPem: string;
	leafCertPem: string;
	pin: string; // sha256 hex of CA SPKI DER
}

// Strict DER: the serialNumber INTEGER must be positive and minimally encoded;
// node/OpenSSL parse leniently, but BoringSSL/Conscrypt (Android) rejects at the
// DER layer — a raw random 16-byte hex serial is a ~50% coin-flip of "No certificate
// found" on the phone. Force the first octet into 0x01..0x7F: top bit clear, no
// leading zero octet.
function serialHex(): string {
	const b = Buffer.from(forge.random.getBytesSync(16), "binary");
	b[0] = 1 + (b.readUInt8(0) % 0x7f);
	return b.toString("hex");
}

export async function loadOrCreateTls(stateDir: string, sanIps: string[]): Promise<TlsMaterial> {
	const p = (n: string) => path.join(stateDir, n);
	let caKeyPem = await fsp.readFile(p("ca-key.pem"), "utf8").catch((e) => (e.code === "ENOENT" ? null : Promise.reject(e)));
	let caCertPem = await fsp.readFile(p("ca-cert.pem"), "utf8").catch((e) => (e.code === "ENOENT" ? null : Promise.reject(e)));

	if (!caKeyPem || !caCertPem) {
		const ca = forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 });
		const cert = forge.pki.createCertificate();
		cert.version = 2; // v3 = DER INTEGER 2 (forge default); raw "3" breaks strict DER parsers
		cert.serialNumber = serialHex();
		cert.validity.notBefore = new Date();
		cert.validity.notAfter = years(cert.validity.notBefore, 10);
		const subject = [
			{ name: "commonName", value: "pi-pocket CA" },
			{ name: "organizationName", value: "pi-pocket" },
		];
		cert.setSubject(subject);
		cert.setIssuer(subject);
		cert.publicKey = ca.publicKey;
		cert.setExtensions([
			{ name: "basicConstraints", cA: true, critical: true },
			{ name: "keyUsage", critical: true, keyCertSign: true, cRLSign: true },
		]);
		cert.sign(ca.privateKey, forge.md.sha256.create());
		caKeyPem = forge.pki.privateKeyToPem(ca.privateKey);
		caCertPem = forge.pki.certificateToPem(cert);
		await writeFile0600(p("ca-key.pem"), caKeyPem);
		await writeFile0600(p("ca-cert.pem"), caCertPem);
	}

	// Leaf: regenerate when missing or when the interface set changed.
	let leafKeyPem = await fsp.readFile(p("leaf-key.pem"), "utf8").catch(() => null);
	let leafCertPem = await fsp.readFile(p("leaf-cert.pem"), "utf8").catch(() => null);
	const needLeaf = !leafKeyPem || !leafCertPem || !sanMatches(leafCertPem, sanIps);
	if (needLeaf) {
		const caKey = forge.pki.privateKeyFromPem(caKeyPem);
		const caCert = forge.pki.certificateFromPem(caCertPem);
		const leaf = forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 });
		const cert = forge.pki.createCertificate();
		cert.version = 2; // v3 = DER INTEGER 2 (forge default); raw "3" breaks strict DER parsers
		cert.serialNumber = serialHex();
		cert.validity.notBefore = new Date();
		cert.validity.notAfter = days(cert.validity.notBefore, 825);
		cert.setSubject([{ name: "commonName", value: "pi-pocket" }]);
		cert.setIssuer(caCert.subject.attributes);
		cert.publicKey = leaf.publicKey;
		cert.setExtensions([
			{ name: "basicConstraints", cA: false },
			{ name: "keyUsage", critical: true, digitalSignature: true, keyEncipherment: true },
			{ name: "extKeyUsage", serverAuth: true },
			{
				name: "subjectAltName",
				altNames: sanIps.map((ip) => ({ type: 7, ip })),
			},
		]);
		cert.sign(caKey, forge.md.sha256.create());
		leafKeyPem = forge.pki.privateKeyToPem(leaf.privateKey);
		leafCertPem = forge.pki.certificateToPem(cert);
		await writeFile0600(p("leaf-key.pem"), leafKeyPem);
		await writeFile0600(p("leaf-cert.pem"), leafCertPem);
	}

	const pin = spkiPin(caCertPem!);
	return { caKeyPem: caKeyPem!, caCertPem: caCertPem!, leafKeyPem: leafKeyPem!, leafCertPem: leafCertPem!, pin };
}

export function spkiPin(certPem: string): string {
	const x = new crypto.X509Certificate(certPem);
	const der = x.publicKey.export({ type: "spki", format: "der" });
	return crypto.createHash("sha256").update(der).digest("hex");
}

function sanMatches(certPem: string, ips: string[]): boolean {
	try {
		const x = new crypto.X509Certificate(certPem);
		const san = (x.subjectAltName ?? "").split(",").map((s) => s.trim().replace(/^IP Address:/, "")).filter(Boolean);
		const want = [...ips].sort();
		const have = san.sort();
		return want.length === have.length && want.every((v, i) => v === have[i]);
	} catch {
		return false;
	}
}

export function tlsOptions(material: TlsMaterial): { key: string; cert: string } {
	return { key: material.leafKeyPem, cert: material.leafCertPem };
}
