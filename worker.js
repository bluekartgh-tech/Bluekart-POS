/* BlueKart Gh — static app + tiny shared-database API on D1.
   GET  /api/state  -> { ok, exists, rev, payload, updatedAt }
   PUT  /api/state  -> body { payload, baseRev }  (409 + current state on conflict)
   GET  /api/health -> { ok, db }
   Everything else is served from ./assets (SPA: unknown paths -> index.html). */

const SHOP_ID = "bluekart-gh";
const MAX_BODY = 4 * 1024 * 1024;

const CREATE_SQL =
  "CREATE TABLE IF NOT EXISTS app_state (" +
  "  id TEXT PRIMARY KEY," +
  "  payload TEXT NOT NULL," +
  "  rev INTEGER NOT NULL DEFAULT 0," +
  "  updated_at INTEGER NOT NULL" +
  ")";

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

async function ensureTable(env) {
  await env.DB.prepare(CREATE_SQL).run();
}

async function readRow(env) {
  return await env.DB
    .prepare("SELECT payload, rev, updated_at FROM app_state WHERE id = ?1")
    .bind(SHOP_ID)
    .first();
}

function safeParse(text) {
  try { return JSON.parse(text); } catch (e) { return null; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return json({ ok: true, db: !!env.DB });
    }

    if (url.pathname === "/api/state") {
      if (!env.DB) return json({ ok: false, error: "database-not-configured" }, 503);

      try {
        await ensureTable(env);
      } catch (e) {
        return json({ ok: false, error: "database-error" }, 500);
      }

      if (request.method === "GET" || request.method === "HEAD") {
        const row = await readRow(env);
        if (!row) return json({ ok: true, exists: false, rev: 0, payload: null, updatedAt: 0 });
        return json({
          ok: true,
          exists: true,
          rev: row.rev,
          payload: safeParse(row.payload),
          updatedAt: row.updated_at
        });
      }

      if (request.method === "PUT" || request.method === "POST") {
        let body = null;
        try { body = await request.json(); } catch (e) { body = null; }
        if (!body || typeof body.payload !== "object" || body.payload === null) {
          return json({ ok: false, error: "bad-payload" }, 400);
        }

        let payload;
        try { payload = JSON.stringify(body.payload); } catch (e) { return json({ ok: false, error: "bad-payload" }, 400); }
        if (payload.length > MAX_BODY) return json({ ok: false, error: "too-large" }, 413);

        const row = await readRow(env);
        const currentRev = row ? Number(row.rev) || 0 : 0;
        const baseRev = Number(body.baseRev) || 0;

        if (body.force !== true && baseRev !== currentRev) {
          return json({
            ok: false,
            conflict: true,
            rev: currentRev,
            payload: row ? safeParse(row.payload) : null,
            updatedAt: row ? row.updated_at : 0
          }, 409);
        }

        const nextRev = currentRev + 1;
        const now = Date.now();
        await env.DB
          .prepare(
            "INSERT INTO app_state (id, payload, rev, updated_at) VALUES (?1, ?2, ?3, ?4) " +
            "ON CONFLICT(id) DO UPDATE SET payload = ?2, rev = ?3, updated_at = ?4"
          )
          .bind(SHOP_ID, payload, nextRev, now)
          .run();

        return json({ ok: true, rev: nextRev, updatedAt: now });
      }

      return json({ ok: false, error: "method-not-allowed" }, 405);
    }

    if (url.pathname.startsWith("/api/")) {
      return json({ ok: false, error: "not-found" }, 404);
    }

    return env.ASSETS.fetch(request);
  }
};
