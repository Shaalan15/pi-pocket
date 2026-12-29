// Small environment probes, injectable into the election so tests can fake
// "pid dead" without spawning anything.

import os from "node:os";

export function isPidAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		// ESRCH = dead; EPERM = alive but ours not to signal.
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

interface NetLike {
	hostname(): string;
	networkInterfaces(): ReturnType<typeof os.networkInterfaces>;
}

/**
 * Non-internal IPv4 addresses (sorted for stable SANs), then loopback.
 * Excludes the link-local scope that Android on a phone hotspot cannot
 * reliably reach (fe80/64).
 */
export function localIpv4s(net: NetLike = os): string[] {
	const out = new Set<string>();
	for (const infos of Object.values(net.networkInterfaces())) {
		for (const info of infos ?? []) {
			if (info.family !== "IPv4" || info.internal) continue;
			if (info.address.startsWith("169.254.")) continue;
			out.add(info.address);
		}
	}
	const sorted = [...out].sort();
	sorted.push("127.0.0.1");
	return sorted;
}

export function machineHostname(net: NetLike = os): string {
	return net.hostname();
}
