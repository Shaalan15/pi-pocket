import { readFile } from "node:fs/promises";
import { Transcriber } from "/home/shaalan/Code/pi-pocket/extension/src/transcribe.ts";

const wav = await readFile(process.argv[2] || "/home/shaalan/.hermes/cache/scratch/vm2.wav");
const tr = new Transcriber();
console.log(JSON.stringify((await tr.transcribe(wav)).text));
tr.dispose();
