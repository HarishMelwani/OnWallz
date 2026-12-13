import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = resolve(here, "../..");
const contractDir = join(repo, "onwallz_contract");
const write = process.argv.includes("--write");
const hashFile = join(repo, "frontend", "src", "artifacts", "onwallz.source.sha256");

function files(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "target" || entry === "node_modules") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...files(full));
    else if (entry.endsWith(".nr") || entry === "Nargo.toml") out.push(full);
  }
  return out;
}

const all = [...files(contractDir), join(repo, "Nargo.toml")].sort();
const hash = createHash("sha256");
for (const file of all) {
  hash.update(relative(repo, file));
  hash.update("\0");
  hash.update(readFileSync(file));
  hash.update("\0");
}
const digest = hash.digest("hex");

if (write) {
  writeFileSync(hashFile, digest + "\n");
  console.log("wrote " + relative(repo, hashFile) + " " + digest);
  process.exit(0);
}

let expected = "";
try {
  expected = readFileSync(hashFile, "utf8").trim();
} catch {
  console.error("missing artifact hash: run scripts/sync-artifact.sh after changing the contract");
  process.exit(1);
}
if (expected !== digest) {
  console.error("contract source changed but the frontend artifact was not synced.");
  console.error("run scripts/sync-artifact.sh and commit frontend/src/artifacts/.");
  process.exit(1);
}
