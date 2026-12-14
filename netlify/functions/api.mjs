// Procurement Activity Board: data API (Netlify Function + Netlify Blobs).
//
// Access codes are set as environment variables in Netlify
// (Project configuration > Environment variables):
//   VIEWER_CODE   read only, for executive management
//   OFFICER_CODE  add and update projects, for procurement desk officers
//   ADMIN_CODE    also set stage owners and delete projects
//
// The codes reach this function in two ways, and either is enough:
//   1. at build time: scripts/inject-codes.mjs writes their SHA-256 fingerprints to lib/codes.mjs
//   2. at runtime: process.env / Netlify.env (not always delivered to Functions v2 handlers)
//
// Routes (all under /api):
//   GET    /health             setup check (never shows the codes)
//   POST   /login              {code} -> {role}
//   GET    /projects           -> [{id, data}]   (ETag / If-None-Match -> 304 when unchanged)
//   POST   /projects           data -> {id}            officer, admin
//   PUT    /projects/:id       data (full replace)     officer, admin
//   PATCH  /projects/:id       data (merge top level)  officer, admin
//   DELETE /projects/:id                               admin
//   GET    /config/roster      -> {exists, data}
//   PUT    /config/roster      data                    admin
//
// Writes are last-write-wins: if two people save the same project at the same moment,
// the later save replaces the earlier one.

import { getStore } from "@netlify/blobs";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { BUILD_CODE_HASHES, BUILD_INFO } from "../../lib/codes.mjs";

const STORE = "procurement-board";
const MAX_BODY_BYTES = 256 * 1024;      // one project record, generous
const MAX_PROJECTS = 2000;
const MAX_FAILS = 30;                   // wrong codes per network address ... (an office shares one address)
const FAIL_WINDOW_MS = 15 * 60 * 1000;  // ... per 15 minutes
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const RANK = { viewer: 1, officer: 2, admin: 3 };
const KEYS = { admin: "ADMIN_CODE", officer: "OFFICER_CODE", viewer: "VIEWER_CODE" };
const REV_KEY = "meta/projects-rev";

const json = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });
const noContent = () => new Response(null, { status: 204, headers: { "cache-control": "no-store" } });

const sha256 = (v) => createHash("sha256").update(String(v)).digest("hex");

// Ignore stray spaces and quote marks pasted around a code in the Netlify settings or at sign-in.
const clean = (v) => String(v ?? "").trim().replace(/^["'“‘]+|["'”’]+$/g, "").trim();

const readEnv = (key) => {
  let v;
  try { v = globalThis.Netlify?.env?.get?.(key); } catch {}
  if (v === undefined || v === null || v === "") v = process.env[key];
  return clean(v);
};

// For each role: the fingerprint of its code, and where it came from. A runtime value wins over the build value.
function codeHashes() {
  const out = {};
  for (const [role, key] of Object.entries(KEYS)) {
    const v = readEnv(key);
    if (v && v.length >= 6) out[role] = { hash: sha256(v), source: "runtime" };
    else if (BUILD_CODE_HASHES?.[role]) out[role] = { hash: BUILD_CODE_HASHES[role], source: "build" };
    else if (v) out[role] = { hash: null, source: "too short" };
    else out[role] = { hash: null, source: "missing" };
  }
  return out;
}

function roleFor(raw) {
  const code = clean(raw);
  if (!code) return null;
  const given = Buffer.from(sha256(code), "hex");
  const codes = codeHashes();
  let found = null;
  // Compare against every role (no early exit) so timing does not reveal which role matched.
  for (const role of ["admin", "officer", "viewer"]) {
    const h = codes[role].hash;
    if (h && /^[0-9a-f]{64}$/.test(h) && timingSafeEqual(given, Buffer.from(h, "hex")) && !found) found = role;
  }
  return found;
}

// Codes may contain characters that are not allowed in HTTP headers, so the client URI-encodes them.
function headerCode(req) {
  const v = req.headers.get("x-access-code") || "";
  try { return decodeURIComponent(v); } catch { return v; }
}

// ---- wrong-code limit, keyed by a fingerprint of the address (raw addresses are not stored)
const failKey = (ip) => `fails/${sha256("pab:" + ip).slice(0, 32)}`;
async function tooManyFails(s, ip) {
  if (!ip) return false;
  const rec = await s.get(failKey(ip), { type: "json" });
  return !!rec && Date.now() - rec.since < FAIL_WINDOW_MS && rec.count >= MAX_FAILS;
}
async function noteFail(s, ip) {
  if (!ip) return;
  const key = failKey(ip);
  const rec = await s.get(key, { type: "json" });
  const fresh = !rec || Date.now() - rec.since >= FAIL_WINDOW_MS;
  await s.setJSON(key, fresh ? { since: Date.now(), count: 1 } : { since: rec.since, count: rec.count + 1 });
}

async function readBody(req) {
  const buf = await req.arrayBuffer();
  if (buf.byteLength > MAX_BODY_BYTES) return { error: json({ error: "too_large" }, 413) };
  let data;
  try { data = JSON.parse(new TextDecoder().decode(buf)); } catch { return { error: json({ error: "bad_json" }, 400) }; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { error: json({ error: "expected_object" }, 400) };
  delete data.id; delete data._ex;
  return { data };
}

// Every change to a project bumps this marker, so polling clients can skip unchanged lists.
const bumpRev = (s) => s.set(REV_KEY, `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`);

export default async (req, context) => {
  try {
    const s = getStore({ name: STORE, consistency: "strong" });
    const url = new URL(req.url);
    let parts;
    try {
      parts = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
    } catch {
      return json({ error: "bad_path" }, 400);
    }
    const method = req.method.toUpperCase();
    const ip = context?.ip || req.headers.get("x-nf-client-connection-ip") || "";

    // ---- setup check: says whether each code reaches this function, never the code itself
    if (parts[0] === "health" && parts.length === 1 && method === "GET") {
      const c = codeHashes();
      const state = (x) => x.source === "runtime" ? "set" : x.source === "build" ? "set (read at build time)"
        : x.source === "too short" ? "too short (needs 6+ characters)" : "missing";
      const all = Object.values(c).map((x) => x.hash).filter(Boolean);
      let storage = "working";
      try { await s.get(REV_KEY); } catch { storage = "not working"; }
      return json({
        function: "running",
        VIEWER_CODE: state(c.viewer),
        OFFICER_CODE: state(c.officer),
        ADMIN_CODE: state(c.admin),
        codes_all_different: new Set(all).size === all.length,
        storage,
        // Diagnostics: names and places only, never the codes.
        debug: (() => {
          let names = Object.keys(process.env);
          try { names = names.concat(Object.keys(globalThis.Netlify?.env?.toObject?.() || {})); } catch {}
          return {
            site_name: context?.site?.name || null,
            deploy_context: context?.deploy?.context || null,
            deploy_id: context?.deploy?.id || null,
            runtime_lookalike_keys: [...new Set(names)].filter((k) => /viewer|officer|admin|code\s*$/i.test(k)),
            build: BUILD_INFO || { ran: false },
          };
        })(),
      });
    }

    // ---- sign-in
    if (parts[0] === "login" && parts.length === 1 && method === "POST") {
      if (await tooManyFails(s, ip)) return json({ error: "too_many_attempts" }, 429);
      let code = "";
      try { code = String((await req.json())?.code ?? ""); } catch {}
      const role = roleFor(code);
      if (!role) { await noteFail(s, ip); return json({ error: "unknown_code" }, 401); }
      return json({ role });
    }

    // ---- everything else needs a valid code
    const role = roleFor(headerCode(req));
    if (!role) {
      if (await tooManyFails(s, ip)) return json({ error: "too_many_attempts" }, 429);
      await noteFail(s, ip);
      return json({ error: "unauthenticated" }, 401);
    }
    const need = (r) => RANK[role] >= RANK[r];

    // ---- projects
    if (parts[0] === "projects" && parts.length <= 2) {
      const id = parts[1];
      if (id !== undefined && !ID_RE.test(id)) return json({ error: "bad_id" }, 400);

      if (!id && method === "GET") {
        const rev = await s.get(REV_KEY);
        const etag = rev ? `"${rev}"` : null;
        if (etag && req.headers.get("if-none-match") === etag) {
          return new Response(null, { status: 304, headers: { etag, "cache-control": "no-store" } });
        }
        const { blobs } = await s.list({ prefix: "projects/" });
        const rows = await Promise.all(
          blobs.map(async (b) => ({ id: b.key.slice("projects/".length), data: await s.get(b.key, { type: "json" }) }))
        );
        return json(rows.filter((r) => r.data && typeof r.data === "object"), 200, etag ? { etag } : {});
      }
      if (!id && method === "POST") {
        if (!need("officer")) return json({ error: "forbidden" }, 403);
        const { data, error } = await readBody(req); if (error) return error;
        const { blobs } = await s.list({ prefix: "projects/" });
        if (blobs.length >= MAX_PROJECTS) return json({ error: "too_many_projects" }, 413);
        const newId = randomUUID().replace(/-/g, "").slice(0, 20);
        await s.setJSON(`projects/${newId}`, data);
        await bumpRev(s);
        return json({ id: newId }, 201);
      }
      if (id && method === "GET") {
        const data = await s.get(`projects/${id}`, { type: "json" });
        return json({ exists: !!data, data: data || undefined });
      }
      if (id && method === "PUT") {
        if (!need("officer")) return json({ error: "forbidden" }, 403);
        const { data, error } = await readBody(req); if (error) return error;
        // Saving a project that an administrator has just deleted would bring it back; refuse instead.
        const cur = await s.get(`projects/${id}`, { type: "json" });
        if (!cur) return json({ error: "not_found" }, 404);
        await s.setJSON(`projects/${id}`, data);
        await bumpRev(s);
        return noContent();
      }
      if (id && method === "PATCH") {
        if (!need("officer")) return json({ error: "forbidden" }, 403);
        const { data, error } = await readBody(req); if (error) return error;
        const cur = await s.get(`projects/${id}`, { type: "json" });
        if (!cur) return json({ error: "not_found" }, 404);
        await s.setJSON(`projects/${id}`, { ...cur, ...data });
        await bumpRev(s);
        return noContent();
      }
      if (id && method === "DELETE") {
        if (!need("admin")) return json({ error: "forbidden" }, 403);
        await s.delete(`projects/${id}`);
        await bumpRev(s);
        return noContent();
      }
      return json({ error: "method_not_allowed" }, 405);
    }

    // ---- stage owners
    if (parts[0] === "config" && parts[1] === "roster" && parts.length === 2) {
      if (method === "GET") {
        const data = await s.get("config/roster", { type: "json" });
        return json({ exists: !!data, data: data || undefined });
      }
      if (method === "PUT") {
        if (!need("admin")) return json({ error: "forbidden" }, 403);
        const { data, error } = await readBody(req); if (error) return error;
        await s.setJSON("config/roster", data);
        return noContent();
      }
      return json({ error: "method_not_allowed" }, 405);
    }

    return json({ error: "not_found" }, 404);
  } catch (e) {
    console.error("api error:", e?.message || e);
    return json({ error: "server_error" }, 500);
  }
};

export const config = { path: "/api/*" };
