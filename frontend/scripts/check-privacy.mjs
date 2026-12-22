/**
 * Fast ABI privacy guard.
 *
 * This is the cheap first layer of T2: it inspects the compiled artifact and
 * fails if a public function or event starts exposing an address/secret-shaped
 * field. The runtime local-network test covers actual logs and call arguments.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadContractArtifact } from "@aztec-labs/stdlib/abi";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(here, "..");
const artifactPath = process.argv[2] ?? join(root, "src", "artifacts", "onwallz.json");
const artifact = loadContractArtifact(JSON.parse(readFileSync(artifactPath, "utf8")));

const failures = [];

// Public output shapes allowed today. Any new event must be added here
// deliberately (and reviewed for privacy) rather than slipping into the ABI.
const allowedEvents = {
  Created: ["wall"],
  Posted: ["wall", "index", "length"],
  Replied: ["wall", "post_id", "length"],
  FogLinked: ["wall", "claimant", "label"],
  FogUnlinked: ["wall"],
  NoteTombstoned: ["post_id"],
};

function shortName(path) {
  return String(path ?? "").split("::").pop();
}

function containsAddress(type) {
  if (!type) return false;
  if (type.kind === "struct") {
    if (/aztecaddress/i.test(String(type.path ?? ""))) return true;
    return (type.fields ?? []).some((field) => containsAddress(field.type));
  }
  if (type.kind === "array") return containsAddress(type.type);
  return false;
}

function isSecretLikeName(name) {
  return /^(owner|author|sender|from|caller|me|account|wallet|address|secret|key|nonce)$/i.test(name);
}

const allFunctions = [
  ...(artifact.functions ?? []),
  ...(artifact.nonDispatchPublicFunctions ?? []),
];
const seen = new Set();
for (const fn of allFunctions) {
  if (seen.has(fn.name)) continue;
  seen.add(fn.name);
  if (fn.functionType !== "public") continue;

  for (const param of fn.parameters ?? []) {
    const name = param.name ?? "";
    const intentionalFogClaimant = fn.name === "_link_fog" && name === "claimant";
    const intentionalPostKey =
      (fn.name === "_publish" || fn.name === "_publish_short") &&
      (name === "nonce" || name === "key");
    if (isSecretLikeName(name) && !intentionalFogClaimant && !intentionalPostKey) {
      failures.push(`public ${fn.name} parameter "${name}" looks like an address/secret field`);
    }
    if (containsAddress(param.type) && !(fn.name === "constructor" && name === "fog_registry")) {
      failures.push(`public ${fn.name} parameter "${name}" has an AztecAddress type`);
    }
  }
  if (containsAddress(fn.returnType)) {
    failures.push(`public ${fn.name} returns an AztecAddress type`);
  }
}

const events = artifact.outputs?.structs?.events ?? [];
for (const event of events) {
  const name = shortName(event.path);
  if (!(name in allowedEvents)) {
    failures.push(`new public event "${name}" is not in the privacy allowlist`);
    continue;
  }
  const names = (event.fields ?? []).map((field) => field.name);
  const expected = allowedEvents[name];
  if (JSON.stringify(names) !== JSON.stringify(expected)) {
    failures.push(
      `${name} fields [${names.join(", ")}] differ from allowed [${expected.join(", ")}]`,
    );
  }
  for (const field of event.fields ?? []) {
    if (containsAddress(field.type)) {
      failures.push(`${name}.${field.name} is an AztecAddress type`);
    }
    if (isSecretLikeName(field.name) && !(name === "FogLinked" && field.name === "claimant")) {
      failures.push(`${name}.${field.name} looks like an address/secret field`);
    }
  }
}

if (failures.length) {
  console.error("privacy ABI guard failed:");
  for (const failure of failures) console.error(" - " + failure);
  process.exit(1);
}

console.log(
  `privacy ABI guard passed: ${events.length} events, ${allFunctions.filter((f) => f.functionType === "public").length} public functions`,
);
