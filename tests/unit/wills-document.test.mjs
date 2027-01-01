import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import {
  getDocument,
  handleDocument,
  parseRangeHeader,
} from "../../src/lib/wills/server/document.ts";

const SECRET = ["test","only","hmac","fixture","value"].join("-");
const NOW = 1_700_000_000_000;
const NOW_SEC = NOW / 1000;
const WILL_ID = "5f2b1c8e-9d47-4a6b-8c31-2e7a90b5d001";
const R2_KEY = "wills/secret/original.pdf";

function memberHeaders(nonce = randomBytes(16).toString("hex")) {
  const identity = {
    sub: "member-42",
    role: "member",
    aud: "collections-wills",
    iat: NOW_SEC - 1,
    exp: NOW_SEC + 59,
    nonce,
  };
  const header = Buffer.from(JSON.stringify(identity)).toString("base64url");
  const signature = createHmac("sha256", SECRET)
    .update(`v1.${header}`)
    .digest("base64url");
  return { "x-essex-identity": header, "x-essex-signature": signature };
}

const fullEnv = {
  WILLS_CATALOGUE_ENABLED: "true",
  COLLECTIONS_IDENTITY_HMAC_SECRET: SECRET,
  WILLS_MEDIA_DATABASE_URL: "postgres://configured",
};

const RECORD = {
  will_id: WILL_ID,
  r2_key: R2_KEY,
  mime: "application/pdf",
  size_bytes: 100,
  original_name: "Will 142.pdf",
  state: "published",
};

/** Fake db: returns RECORD; records every statement; can be told to throw.
 * claim_nonce queries are answered from a shared Set modelling the Neon
 * nonce table, so replay across handler invocations is rejected. */
function fakeDb(row = RECORD, claimedNonces = new Set()) {
  const queries = [];
  return {
    queries,
    claimedNonces,
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (row === "throw") throw new Error("db touched");
      if (sql.includes("claim_nonce")) {
        const nonce = params[0];
        if (claimedNonces.has(nonce)) return [{ claimed: false }];
        claimedNonces.add(nonce);
        return [{ claimed: true }];
      }
      return row === null ? [] : [row];
    },
  };
}

/** Fake R2: serves a 100-byte buffer honoring {range:{offset,length}} and {suffix}. */
function fakeR2({ etag = '"abc123"', missing = false } = {}) {
  const bytes = Uint8Array.from({ length: 100 }, (_, i) => i % 256);
  const gets = [];
  return {
    gets,
    bytes,
    async get(key, options = {}) {
      gets.push({ key, options });
      if (missing) return null;
      const range = options.range;
      let slice = bytes;
      if (range && typeof range.suffix === "number") {
        slice = bytes.slice(bytes.length - range.suffix);
      } else if (range && typeof range.offset === "number") {
        const length = range.length ?? bytes.length - range.offset;
        slice = bytes.slice(range.offset, range.offset + length);
      }
      return {
        body: slice,
        size: bytes.length,
        httpMetadata: { contentType: "application/pdf" },
        etag,
        range: null,
      };
    },
  };
}

function request(path, { method = "GET", headers = {} } = {}) {
  const init = { method, headers: { ...memberHeaders(), ...headers } };
  return new Request(`https://collections.test${path}`, init);
}

function collector() {
  const lines = [];
  return { lines, audit: (line) => lines.push(line) };
}

test("getDocument queries the media view only (view performs the published JOIN)", async () => {
  const db = fakeDb();
  const record = await getDocument(db, WILL_ID);
  assert.equal(record.r2Key, R2_KEY);
  assert.equal(record.sizeBytes, 100);
  const { sql } = db.queries[0];
  assert.match(sql, /FROM collections\.wills_media_documents/);
  assert.doesNotMatch(sql, /wills_catalogue|wills_revisions|FROM collections\.wills_documents/);
});

test("parseRangeHeader covers start/end, open-ended, suffix, and rejections", () => {
  assert.deepEqual(parseRangeHeader(null, 100), { kind: "full" });
  assert.deepEqual(parseRangeHeader("bytes=0-9", 100), {
    kind: "range",
    start: 0,
    end: 9,
  });
  assert.deepEqual(parseRangeHeader("bytes=90-", 100), {
    kind: "range",
    start: 90,
    end: 99,
  });
  assert.deepEqual(parseRangeHeader("bytes=-10", 100), {
    kind: "range",
    start: 90,
    end: 99,
  });
  assert.deepEqual(parseRangeHeader("bytes=-500", 100), {
    kind: "range",
    start: 0,
    end: 99,
  });
  assert.deepEqual(parseRangeHeader("bytes=10-500", 100), {
    kind: "range",
    start: 10,
    end: 99,
  });
  assert.equal(parseRangeHeader("bytes=100-", 100).kind, "rejected");
  assert.equal(parseRangeHeader("bytes=50-40", 100).kind, "rejected");
  assert.equal(parseRangeHeader("bytes=-0", 100).kind, "rejected");
  assert.equal(parseRangeHeader("bytes=0-1,4-5", 100).kind, "rejected");
  assert.equal(parseRangeHeader("items=0-1", 100).kind, "rejected");
  assert.equal(parseRangeHeader("bytes=abc", 100).kind, "rejected");
});

test("flag off => 503 first, even with a valid identity, before any lookup", async () => {
  const db = fakeDb("throw");
  const { lines, audit } = collector();
  for (const flag of [undefined, "", "false", "TRUE"]) {
    const env = {
      ...fullEnv,
      WILLS_CATALOGUE_ENABLED: flag,
    };
    const res = await handleDocument(
      request(`/api/wills/${WILL_ID}/pdf`),
      env,
      { db, r2: fakeR2(), audit, now: NOW },
    );
    assert.equal(res.status, 503, `flag ${String(flag)} must 503`);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await res.json(), {
      error: {
        code: "service_unavailable",
        message: "Document service is temporarily unavailable.",
      },
    });
  }
  assert.equal(db.queries.length, 0, "flag off must not query the db");
  const last = JSON.parse(lines.at(-1));
  assert.equal(last.event, "wills_document_access");
  assert.equal(last.status, 503);
});

test("guest/direct host => 401 BEFORE any lookup (fake db throws if touched)", async () => {
  const db = fakeDb("throw");
  const { lines, audit } = collector();
  const guest = new Request(
    `https://collections.test/api/wills/${WILL_ID}/pdf`,
  );
  const res = await handleDocument(guest, fullEnv, {
    db,
    r2: fakeR2(),
    audit,
    now: NOW,
  });
  assert.equal(res.status, 401, "401, not the db's 503, proves no lookup happened");
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  const body = await res.json();
  assert.equal(body.error.code, "unauthorized");
  assert.equal(db.queries.length, 0);
  const last = JSON.parse(lines.at(-1));
  assert.equal(last.status, 401);
  assert.equal(last.sub, null);

  // A signed-but-wrong-key identity also never reaches the db.
  const forged = new Request(
    `https://collections.test/api/wills/${WILL_ID}/pdf`,
    {
      headers: (() => {
        const identity = {
          sub: "member-42",
          role: "member",
          aud: "collections-wills",
          iat: NOW_SEC - 1,
          exp: NOW_SEC + 59,
          nonce: randomBytes(16).toString("hex"),
        };
        const header = Buffer.from(JSON.stringify(identity)).toString("base64url");
        const signature = createHmac("sha256", "wrong-secret")
          .update(`v1.${header}`)
          .digest("base64url");
        return { "x-essex-identity": header, "x-essex-signature": signature };
      })(),
    },
  );
  const forgedRes = await handleDocument(forged, fullEnv, {
    db,
    r2: fakeR2(),
    audit,
    now: NOW,
  });
  assert.equal(forgedRes.status, 401);
  assert.equal(db.queries.length, 0);
});

test("rate limit returns 429 after 60 member requests in a minute", async () => {
  const rateKey = `pdf-limiter-${Date.now()}`;
  const db = fakeDb();
  const r2 = fakeR2();
  const { audit } = collector();
  let last = null;
  for (let i = 0; i < 61; i++) {
    last = await handleDocument(
      request(`/api/wills/${WILL_ID}/pdf`),
      fullEnv,
      { db, r2, audit, now: NOW, rateKey },
    );
  }
  assert.equal(last.status, 429);
  assert.equal(last.headers.get("Retry-After"), "60");
});

test("invalid UUID => 400 before lookup", async () => {
  const db = fakeDb("throw");
  const res = await handleDocument(request(`/api/wills/${WILL_ID}/pdf`), fullEnv, {
    db,
    r2: fakeR2(),
    id: "not-a-uuid",
    audit: () => {},
    now: NOW,
    rateKey: `uuid-${Date.now()}`,
  });
  assert.equal(res.status, 400);
  assert.equal(db.queries.length, 0);
});

test("same-domain namespace path /collections/api/wills/{id}/pdf parses the id", async () => {
  // No deps.id: the fallback regex must extract the Will ID from the
  // namespaced browser path exactly as it does from the legacy path.
  const { lines, audit } = collector();
  const res = await handleDocument(
    request(`/collections/api/wills/${WILL_ID}/pdf`),
    fullEnv,
    { db: fakeDb(), r2: fakeR2(), audit, now: NOW, rateKey: `ns-${Date.now()}` },
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Type"), "application/pdf");
  const last = JSON.parse(lines.at(-1));
  assert.equal(last.willId, WILL_ID, "id must come from the namespaced path");
});

test("missing WILLS_MEDIA_DATABASE_URL or ARCHIVES binding => 503", async () => {
  const { WILLS_MEDIA_DATABASE_URL: _url, ...withoutDb } = fullEnv;
  const noDb = await handleDocument(request(`/api/wills/${WILL_ID}/pdf`), withoutDb, {
    r2: fakeR2(),
    audit: () => {},
    now: NOW,
    rateKey: `nodb-${Date.now()}`,
  });
  assert.equal(noDb.status, 503);

  const noR2 = await handleDocument(request(`/api/wills/${WILL_ID}/pdf`), fullEnv, {
    db: fakeDb(),
    r2: null,
    audit: () => {},
    now: NOW,
    rateKey: `nor2-${Date.now()}`,
  });
  assert.equal(noR2.status, 503);
});

test("unknown or held/unpublished document => 404, never the key", async () => {
  const { lines, audit } = collector();
  const res = await handleDocument(request(`/api/wills/${WILL_ID}/pdf`), fullEnv, {
    db: fakeDb(null), // held rows are excluded by the query itself
    r2: fakeR2(),
    audit,
    now: NOW,
    rateKey: `nf-${Date.now()}`,
  });
  assert.equal(res.status, 404);
  const text = JSON.stringify(await res.json());
  assert.ok(!text.includes("wills/secret"), "no key in error body");
  for (const line of lines) assert.ok(!line.includes(R2_KEY), "no key in audit");
});

test("206 single range with Content-Range and ranged bytes", async () => {
  const r2 = fakeR2();
  const res = await handleDocument(
    request(`/api/wills/${WILL_ID}/pdf`, { headers: { Range: "bytes=10-19" } }),
    fullEnv,
    { db: fakeDb(), r2, audit: () => {}, now: NOW, rateKey: `r1-${Date.now()}` },
  );
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("Content-Range"), "bytes 10-19/100");
  assert.equal(res.headers.get("Content-Length"), "10");
  assert.equal(res.headers.get("Accept-Ranges"), "bytes");
  assert.equal(res.headers.get("Cache-Control"), "private, no-store");
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(res.headers.get("Content-Type"), "application/pdf");
  const body = new Uint8Array(await res.arrayBuffer());
  assert.equal(body.length, 10);
  assert.deepEqual(body, r2.bytes.slice(10, 20));
  assert.deepEqual(r2.gets[0].options.range, { offset: 10, length: 10 });
});

test("suffix range => 206 over the tail", async () => {
  const r2 = fakeR2();
  const res = await handleDocument(
    request(`/api/wills/${WILL_ID}/pdf`, { headers: { Range: "bytes=-25" } }),
    fullEnv,
    { db: fakeDb(), r2, audit: () => {}, now: NOW, rateKey: `r2-${Date.now()}` },
  );
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("Content-Range"), "bytes 75-99/100");
  const body = new Uint8Array(await res.arrayBuffer());
  assert.deepEqual(body, r2.bytes.slice(75));
});

test("unsatisfiable and multi-range => 416 with Content-Range bytes */size", async () => {
  for (const spec of ["bytes=500-600", "bytes=50-40", "bytes=0-1,4-5"]) {
    const res = await handleDocument(
      request(`/api/wills/${WILL_ID}/pdf`, { headers: { Range: spec } }),
      fullEnv,
      {
        db: fakeDb(),
        r2: fakeR2(),
        audit: () => {},
        now: NOW,
        rateKey: `r16-${spec}-${Date.now()}`,
      },
    );
    assert.equal(res.status, 416, spec);
    assert.equal(res.headers.get("Content-Range"), "bytes */100", spec);
    const body = await res.json();
    assert.equal(body.error.code, "range_not_satisfiable", spec);
  }
});

test("If-None-Match hit => 304 with no body", async () => {
  const r2 = fakeR2({ etag: '"abc123"' });
  const res = await handleDocument(
    request(`/api/wills/${WILL_ID}/pdf`, {
      headers: { "If-None-Match": '"abc123"' },
    }),
    fullEnv,
    { db: fakeDb(), r2, audit: () => {}, now: NOW, rateKey: `304-${Date.now()}` },
  );
  assert.equal(res.status, 304);
  assert.equal(res.headers.get("ETag"), '"abc123"');
  assert.equal(res.headers.get("Cache-Control"), "private, no-store");
  assert.equal(await res.text(), "");
});

test("HEAD returns full headers and no body", async () => {
  const r2 = fakeR2();
  const res = await handleDocument(
    request(`/api/wills/${WILL_ID}/pdf`, { method: "HEAD" }),
    fullEnv,
    { db: fakeDb(), r2, audit: () => {}, now: NOW, rateKey: `head-${Date.now()}` },
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Length"), "100");
  assert.equal(res.headers.get("Content-Type"), "application/pdf");
  assert.equal(res.headers.get("Accept-Ranges"), "bytes");
  assert.equal(await res.text(), "", "HEAD must not send a body");
  // HEAD probes with a one-byte window; the full size still comes from metadata.
  assert.deepEqual(r2.gets[0].options.range, { offset: 0, length: 1 });
});

test("download=1 => attachment; default => inline; safe filename", async () => {
  const inline = await handleDocument(
    request(`/api/wills/${WILL_ID}/pdf`),
    fullEnv,
    {
      db: fakeDb(),
      r2: fakeR2(),
      audit: () => {},
      now: NOW,
      rateKey: `d0-${Date.now()}`,
    },
  );
  assert.equal(
    inline.headers.get("Content-Disposition"),
    'inline; filename="Will 142.pdf"',
  );

  const attach = await handleDocument(
    request(`/api/wills/${WILL_ID}/pdf?download=1`),
    fullEnv,
    {
      db: fakeDb(),
      r2: fakeR2(),
      audit: () => {},
      now: NOW,
      rateKey: `d1-${Date.now()}`,
    },
  );
  assert.match(
    attach.headers.get("Content-Disposition"),
    /^attachment; filename="/,
  );

  const hostile = await handleDocument(
    request(`/api/wills/${WILL_ID}/pdf?download=1`),
    fullEnv,
    {
      db: fakeDb({ ...RECORD, original_name: 'evil"; rm -rf /.pdf' }),
      r2: fakeR2(),
      audit: () => {},
      now: NOW,
      rateKey: `dh-${Date.now()}`,
    },
  );
  const disposition = hostile.headers.get("Content-Disposition");
  assert.ok(!disposition.includes('";'), "quotes must be neutralized");
  assert.match(disposition, /^attachment; filename="[^"]*"$/);
});

test("audit lines carry event/sub/willId/status/range and NEVER the r2 key", async () => {
  const { lines, audit } = collector();
  await handleDocument(
    request(`/api/wills/${WILL_ID}/pdf`, { headers: { Range: "bytes=0-9" } }),
    fullEnv,
    { db: fakeDb(), r2: fakeR2(), audit, now: NOW, rateKey: `audit-${Date.now()}` },
  );
  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(entry).sort(), [
    "event",
    "range",
    "status",
    "sub",
    "willId",
  ]);
  assert.equal(entry.event, "wills_document_access");
  assert.equal(entry.sub, "member-42");
  assert.equal(entry.willId, WILL_ID);
  assert.equal(entry.status, 206);
  assert.equal(entry.range, true);
  assert.ok(!lines[0].includes(R2_KEY));
  assert.ok(!lines[0].includes("secret"));
});

test("missing R2 object => 404", async () => {
  const res = await handleDocument(request(`/api/wills/${WILL_ID}/pdf`), fullEnv, {
    db: fakeDb(),
    r2: fakeR2({ missing: true }),
    audit: () => {},
    now: NOW,
    rateKey: `miss-${Date.now()}`,
  });
  assert.equal(res.status, 404);
});

test("replayed identity nonce => 401 on second use, lookup runs once", async () => {
  const db = fakeDb();
  const headers = memberHeaders("replay-nonce-1234567890");
  const make = () =>
    new Request(`https://collections.test/api/wills/${WILL_ID}/pdf`, { headers });
  const first = await handleDocument(make(), fullEnv, {
    db, r2: fakeR2(), audit: () => {}, now: NOW, rateKey: `replay-${Date.now()}`,
  });
  assert.equal(first.status, 200);
  const second = await handleDocument(make(), fullEnv, {
    db, r2: fakeR2(), audit: () => {}, now: NOW, rateKey: `replay2-${Date.now()}`,
  });
  assert.equal(second.status, 401, "cross-isolate replay must be rejected by the DB claim");
  const lookups = db.queries.filter((q) => q.sql.includes("wills_media_documents"));
  assert.equal(lookups.length, 1, "replay must not reach the document lookup");
});

test("nonce claim store down => 503, never authorized", async () => {
  const db = fakeDb();
  const res = await handleDocument(request(`/api/wills/${WILL_ID}/pdf`), fullEnv, {
    db,
    r2: fakeR2(),
    audit: () => {},
    now: NOW,
    rateKey: `claimdown-${Date.now()}`,
    claimNonce: async () => { throw new Error("neon unreachable"); },
  });
  assert.equal(res.status, 503);
  assert.equal(
    db.queries.filter((q) => q.sql.includes("wills_media_documents")).length,
    0,
    "claim failure must not reach the document lookup",
  );
});
