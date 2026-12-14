/*
 * Procurement Activity Board: hosted data client.
 * Gives the board page the same small data interface it used inside Claude
 * (window.claude.use("db") / use("user")), backed by the site's own /api function.
 * Sign-in is by access code; the code decides the role:
 *   viewer  - read only (executive management)
 *   officer - add and update projects (procurement desk officers)
 *   admin   - also set stage owners and delete projects
 */
(function () {
  "use strict";

  var API = "/api";
  var POLL_MS = 15000;              // how often open boards check for changes
  var SESSION_KEY = "pab:session";
  var ROLE_LABEL = { viewer: "View only", officer: "Officer", admin: "Administrator" };

  var ls = {
    get: function (k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };

  var session = ls.get(SESSION_KEY);
  if (!session || !session.code || !session.name || !session.role) session = null;

  function fail(code, msg) { var e = new Error(msg || code); e.code = code; return e; }

  function signOut() { ls.del(SESSION_KEY); session = null; location.reload(); }

  async function api(method, path, body, extraHeaders) {
    var res;
    try {
      res = await fetch(API + path, {
        method: method,
        cache: "no-store",
        headers: Object.assign({ "content-type": "application/json", "x-access-code": session ? encodeURIComponent(session.code) : "" }, extraHeaders || {}),
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    } catch (e) { throw fail("unavailable", "network"); }
    if (res.status === 401) { signOut(); throw fail("unauthenticated"); }
    // The page treats invalid_argument as "you have view access".
    if (res.status === 403) throw fail("invalid_argument", "forbidden");
    if (res.status === 413) throw fail("quota_exceeded", "too large");
    if (res.status === 404) throw fail("not_found", "not found");
    if (res.status === 304) return { notModified: true };
    if (!res.ok) throw fail(res.status >= 500 ? "unavailable" : "failed", "HTTP " + res.status);
    if (res.status === 204) return null;
    var out = await res.json();
    var tag = res.headers.get("etag");
    return tag ? { etag: tag, body: out } : out;
  }

  // ---------- sign-in screen ----------
  function css() {
    var s = document.createElement("style");
    s.textContent =
      ".pab-gate{position:fixed;inset:0;z-index:100;display:grid;place-items:center;background:var(--bg,#f4f7f5);padding:24px max(16px,env(safe-area-inset-left,0px))}" +
      ".pab-card{width:min(420px,100%);background:var(--surface,#fff);border:1px solid var(--line,#d6e2db);border-radius:14px;box-shadow:0 8px 24px rgba(20,35,28,.08);overflow:hidden}" +
      ".pab-card header{background:var(--brand,#14532d);color:var(--brand-ink,#fff);padding:18px 20px}" +
      ".pab-card header div{font-size:11px;letter-spacing:.12em;text-transform:uppercase;opacity:.8;font-weight:600}" +
      ".pab-card h1{font-family:var(--f-display,system-ui);font-size:22px;margin:4px 0 0}" +
      ".pab-card form{display:grid;gap:12px;padding:18px 20px 20px}" +
      ".pab-card label{display:grid;gap:4px;font-size:12px;font-weight:600;color:var(--muted,#5b6f65)}" +
      ".pab-card input{border:1px solid var(--line,#d6e2db);background:var(--bg,#f4f7f5);border-radius:8px;padding:10px;font:inherit;font-size:15px;color:var(--ink,#14231c)}" +
      ".pab-card button{border:0;border-radius:8px;padding:11px;font:inherit;font-weight:700;background:var(--accent,#c9a227);color:#1d1600;cursor:pointer}" +
      ".pab-card .err{color:var(--bad,#b3261e);font-size:13px;min-height:1em}" +
      ".pab-card p{margin:0;font-size:12.5px;color:var(--muted,#5b6f65)}" +
      ".pab-who{display:inline-flex;align-items:center;gap:8px}" +
      ".pab-who button{border:1px solid rgba(255,255,255,.35);background:transparent;color:inherit;border-radius:8px;padding:6px 10px;font:inherit;font-weight:600;cursor:pointer}";
    document.head.appendChild(s);
  }

  function gate() {
    return new Promise(function (resolve) {
      var wrap = document.createElement("div");
      wrap.className = "pab-gate";
      wrap.innerHTML =
        '<div class="pab-card" role="dialog" aria-modal="true" aria-labelledby="pab-t">' +
        '<header><div>National Sugar Development Council</div><h1 id="pab-t">Procurement Activity Board</h1></header>' +
        '<form id="pab-form" autocomplete="on">' +
        '<p>Enter your name and the access code you were given by the Procurement Department.</p>' +
        '<label>Your name<input id="pab-name" name="name" required maxlength="60" autocomplete="name"></label>' +
        '<label>Access code<input id="pab-code" name="code" type="password" required maxlength="100" autocomplete="current-password"></label>' +
        '<div class="err" id="pab-err" role="alert"></div>' +
        '<button type="submit" id="pab-go">Open the board</button>' +
        "</form></div>";
      document.body.appendChild(wrap);
      var f = wrap.querySelector("#pab-form"), err = wrap.querySelector("#pab-err"), go = wrap.querySelector("#pab-go");
      setTimeout(function () { wrap.querySelector("#pab-name").focus(); }, 30);
      f.addEventListener("submit", async function (ev) {
        ev.preventDefault();
        var name = wrap.querySelector("#pab-name").value.trim();
        var code = wrap.querySelector("#pab-code").value.trim();
        if (!name || !code) { err.textContent = "Enter your name and access code."; return; }
        go.disabled = true; go.textContent = "Checking…"; err.textContent = "";
        try {
          var res = await fetch(API + "/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code }) });
          if (res.status === 401) { err.textContent = "That access code is not recognised. Check it and try again."; return; }
          if (res.status === 429) { err.textContent = "Too many attempts. Wait a few minutes and try again."; return; }
          if (!res.ok) { err.textContent = "The board could not be reached. Try again in a moment."; return; }
          var data = await res.json();
          session = { code: code, name: name, role: data.role };
          ls.set(SESSION_KEY, session);
          wrap.remove();
          resolve();
        } catch (e) {
          err.textContent = "The board could not be reached. Check your connection and try again.";
        } finally { go.disabled = false; go.textContent = "Open the board"; }
      });
    });
  }

  function addSignOut() {
    var meta = document.querySelector(".mast .meta");
    if (!meta || !session) return;
    var who = document.createElement("span");
    who.className = "pab-who";
    who.appendChild(document.createTextNode(session.name + " · " + (ROLE_LABEL[session.role] || session.role)));
    var b = document.createElement("button");
    b.type = "button"; b.textContent = "Sign out";
    b.addEventListener("click", signOut);
    who.appendChild(b);
    meta.insertBefore(who, meta.firstChild);
  }

  var ready = new Promise(function (resolve) {
    function start() {
      css();
      if (session) { addSignOut(); resolve(); }
      else gate().then(function () { addSignOut(); resolve(); });
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
    else start();
  });

  // ---------- live data: polling with immediate refresh after each save ----------
  var projectListeners = [], docListeners = {};
  var timer = null, lastEtag = null, failures = 0;

  function checked() { try { window.dispatchEvent(new CustomEvent("pab:checked")); } catch (e) {} }

  async function refreshProjects(force) {
    if (!projectListeners.length) return;
    try {
      var r = await api("GET", "/projects", undefined, lastEtag && !force ? { "if-none-match": lastEtag } : null);
      failures = 0;
      if (r && r.notModified) { checked(); return; }
      var rows = Array.isArray(r) ? r : r.body;
      lastEtag = Array.isArray(r) ? null : r.etag;
      var snap = { docs: rows.map(function (x) { return { id: x.id, data: function () { return x.data; } }; }) };
      projectListeners.forEach(function (l) { try { l.next(snap); } catch (e) { console.error(e); } });
    } catch (e) {
      // Keep the last good view; tell the page after two misses in a row. The next poll retries.
      failures += 1;
      if (failures === 2) projectListeners.forEach(function (l) { try { l.error && l.error(e); } catch (x) {} });
    }
  }
  async function refreshDoc(path) {
    var fns = docListeners[path]; if (!fns || !fns.length) return;
    try {
      var r = await api("GET", path);
      var snap = { exists: !!r.exists, data: function () { return r.exists ? r.data : undefined; } };
      fns.forEach(function (fn) { try { fn(snap); } catch (e) { console.error(e); } });
    } catch (e) {}
  }
  function refreshAll(force) { return Promise.all([refreshProjects(force)].concat(Object.keys(docListeners).map(refreshDoc))); }
  function startPolling() {
    if (timer) return;
    timer = setInterval(function () { if (!document.hidden) refreshAll(); }, POLL_MS);
    document.addEventListener("visibilitychange", function () { if (!document.hidden) refreshAll(); });
    window.addEventListener("online", function () { refreshAll(); });
  }

  function docRef(collection, id) {
    var path = "/" + collection + "/" + encodeURIComponent(id);
    return {
      id: id,
      path: collection + "/" + id,
      get: async function () { var r = await api("GET", path); return { exists: !!r.exists, data: function () { return r.data; } }; },
      set: async function (data) { await api("PUT", path, data); await refreshAll(true); },
      update: async function (data) { await api("PATCH", path, data); await refreshAll(true); },
      delete: async function () { await api("DELETE", path); await refreshAll(true); },
      onSnapshot: function (next) {
        (docListeners[path] = docListeners[path] || []).push(next);
        startPolling(); setTimeout(function () { refreshDoc(path); }, 0);
        return function () { docListeners[path] = docListeners[path].filter(function (f) { return f !== next; }); };
      }
    };
  }

  var db = {
    collection: function (name) {
      return {
        doc: function (id) { return docRef(name, id); },
        add: async function (data) { var r = await api("POST", "/" + name, data); await refreshAll(true); return docRef(name, r.id); },
        onSnapshot: function (next, error) {
          if (name !== "projects") throw fail("invalid_argument", "unknown collection");
          var l = { next: next, error: error };
          projectListeners.push(l);
          startPolling(); setTimeout(function () { refreshProjects(true); }, 0);
          return function () { projectListeners = projectListeners.filter(function (x) { return x !== l; }); };
        }
      };
    },
    doc: function (path) { var p = path.split("/"); return docRef(p[0], p[1]); }
  };

  var user = {
    id: async function () { return session.name; },
    me: async function () { return { id: session.name, name: session.name }; },
    isOwner: function () { return session.role === "admin"; },
    canEdit: async function () { return session.role === "admin"; },
    can: async function (what) { return what === "data.write" ? session.role !== "viewer" : null; },
    profiles: async function (ids) { var o = {}; (ids || []).forEach(function (i) { o[i] = { name: String(i) }; }); return o; }
  };

  window.claude = {
    use: async function (name) {
      await ready;
      if (name === "db") return db;
      if (name === "user") return user;
      return null;
    }
  };
})();
