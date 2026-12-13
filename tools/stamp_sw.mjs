// Stamps sw.js with lifesci-<APP_VERSION>-<hash of the shell files>, the same rule as
// life-sci tools/build_app.py (sha256 over "path\0bytes" for each SHELL entry, first 10 hex digits),
// so a changed shell file always installs a new cache. Run: node tools/stamp_sw.mjs
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const sw = readFileSync(`${root}sw.js`, "utf8");
const shell = [...sw.match(/const SHELL = \[(.*?)\];/s)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
const hash = createHash("sha256");
for (const rel of shell) {
  hash.update(Buffer.concat([Buffer.from(rel), Buffer.from([0]), readFileSync(`${root}${rel === "./" ? "index.html" : rel}`)]));
}
const version = readFileSync(`${root}app.js`, "utf8").match(/export const APP_VERSION = "([^"]+)"/)[1];
const stamp = `lifesci-${version}-${hash.digest("hex").slice(0, 10)}`;
writeFileSync(`${root}sw.js`, sw.replace(/const VERSION = "[^"]*";/, `const VERSION = "${stamp}";`));
console.log(`stamped sw.js with ${stamp}`);
