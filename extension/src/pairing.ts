// Pair payload assembly (DESIGN.md "Pairing"): the JSON encoded into the QR.

import type { PairPayload } from "./types.ts";

export function assemblePairPayload(args: { primaryIp: string; port: number; token: string; pin: string }): PairPayload {
	return {
		v: 1,
		url: `https://${args.primaryIp}:${args.port}`,
		token: args.token,
		pin: args.pin,
	};
}
