import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = resolve(here, "../..");
const contractDir = join(repo, "onwallz_contract");
const write = process.argv.includes("--write");
const hashFile = join(repo, "frontend", "src", "artifacts", "onwallz.source.sha256");
const artifactFile = join(repo, "frontend", "src", "artifacts", "onwallz.json");

function assertRawArtifact() {
  let artifact;
  try {
    artifact = JSON.parse(readFileSync(artifactFile, "utf8"));
  } catch (error) {
    console.error("cannot read frontend/src/artifacts/onwallz.json:", error.message);
    process.exit(1);
  }

  const failures = [];
  if (!artifact || typeof artifact !== "object") {
    failures.push("top-level JSON is not an object");
  } else {
    if (!artifact.file_map || typeof artifact.file_map !== "object") {
      failures.push("missing raw file_map");
    }
    if ("storageLayout" in artifact) {
      failures.push("has processed storageLayout instead of raw compiler shape");
    }
    if (!Array.isArray(artifact.functions) || artifact.functions.length === 0) {
      failures.push("functions is not a non-empty array");
    } else {
      for (const fn of artifact.functions) {
        if (!fn || typeof fn.name !== "string") {
          failures.push("function entry missing name");
          break;
        }
        if (typeof fn.bytecode !== "string") {
          failures.push(`function ${fn.name} bytecode is not a raw string`);
          break;
        }
        if (!fn.abi || typeof fn.abi !== "object") {
          failures.push(`function ${fn.name} is missing raw abi`);
          break;
        }
      }
    }
  }

  if (failures.length) {
    console.error("frontend contract artifact is not the raw compiler output:");
    for (const failure of failures) console.error(" - " + failure);
    console.error("Run `npm run sync:artifact` from frontend/ (it copies the raw target artifact).");
    process.exit(1);
  }
}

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

assertRawArtifact();

if (write) {
  writeFileSync(hashFile, digest + "\n");
  console.log("wrote " + relative(repo, hashFile) + " " + digest);
  process.exit(0);
}

let expected = "";
try {
  expected = readFileSync(hashFile, "utf8").trim();
} catch {
  console.error("missing artifact hash: run `npm run sync:artifact` from frontend/ after changing the contract");
  process.exit(1);
}
if (expected !== digest) {
  console.error("contract source changed but the frontend artifact was not synced.");
  console.error("run `npm run sync:artifact` from frontend/ and commit frontend/src/artifacts/.");
  process.exit(1);
}
