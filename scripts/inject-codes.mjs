// Runs on Netlify at build time (see netlify.toml). Reads the three access codes
// from the project's environment variables and writes their SHA-256 fingerprints
// (never the codes themselves) into lib/codes.mjs, which the data function bundles.
// This keeps sign-in working even when Netlify does not pass environment variables
// to the function at runtime.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

const clean = (v) => String(v ?? "").trim().replace(/^["'“‘]+|["'”’]+$/g, "").trim();
const fp = (v) => createHash("sha256").update(v).digest("hex");

const out = {};
for (const [role, key] of [["viewer", "VIEWER_CODE"], ["officer", "OFFICER_CODE"], ["admin", "ADMIN_CODE"]]) {
  const v = clean(process.env[key]);
  if (!v) console.log(`[access codes] ${key}: NOT FOUND at build time. Add it under Project configuration > Environment variables (scope must include Builds), then redeploy.`);
  else if (v.length < 6) console.log(`[access codes] ${key}: too short (needs 6+ characters).`);
  else console.log(`[access codes] ${key}: found.`);
  out[role] = v && v.length >= 6 ? fp(v) : null;
}

// Diagnostics for /api/health: which project and context this build ran for, and the NAMES
// (never the values) of any variables that look like access codes, so a misspelt key shows up.
const info = {
  ran: true,
  at: new Date().toISOString(),
  on_netlify: process.env.NETLIFY === "true",
  site_name: process.env.SITE_NAME || null,
  context: process.env.CONTEXT || null,
  lookalike_keys: Object.keys(process.env).filter((k) => /viewer|officer|admin|code\s*$/i.test(k)),
};
console.log(`[access codes] build info: ${JSON.stringify(info)}`);

writeFileSync(new URL("../lib/codes.mjs", import.meta.url),
  "// Generated at build time by scripts/inject-codes.mjs. Fingerprints only, never the codes.\n" +
  `export const BUILD_CODE_HASHES = ${JSON.stringify(out)};\n` +
  `export const BUILD_INFO = ${JSON.stringify(info)};\n`);
