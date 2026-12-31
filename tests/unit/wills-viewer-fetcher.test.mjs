import { test } from "node:test";
import assert from "node:assert/strict";

// Tasks 4.1/4.3: same-origin PDF requests through pdfEndpointUrl with mocked
// fetch (the platform endpoint does not exist yet — external blocker).
const F = await import("../../src/scripts/viewer/fetcher.ts");
const C = await import("../../src/lib/wills/contracts.ts");

function response({ ok = true, status = 200, headers = {}, body = null } = {}) {
  return {
    ok,
    status,
    headers: {
      get: (name) => (Object.hasOwn(headers, name) ? headers[name] : null),
    },
    blob: async () => {
      if (body === null) throw new Error("response has no body");
      return body;
    },
  };
}

test("preflight is a same-origin HEAD through pdfEndpointUrl", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return response();
  };
  const result = await F.preflightPdf(fetchImpl, "abc-123");
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, C.pdfEndpointUrl("abc-123", false));
  assert.match(calls[0].url, /^\/collections\/api\/wills\/abc-123\/pdf\?download=0$/);
  assert.ok(
    !calls[0].url.includes("://"),
    "must be a same-origin path, never an absolute/external URL",
  );
  assert.equal(calls[0].init.method, "HEAD");
  assert.equal(calls[0].init.credentials, "same-origin");
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(calls[0].init.headers.Accept, "application/pdf");
});

test("download requests attachment disposition via download=1 GET", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return response({
      headers: { "Content-Disposition": 'attachment; filename="w.pdf"' },
    });
  };
  const result = await F.requestDownload(fetchImpl, "abc-123");
  assert.equal(result.ok, true);
  assert.equal(calls[0].url, C.pdfEndpointUrl("abc-123", true));
  assert.equal(calls[0].init.method, "GET");
  assert.equal(
    result.header("Content-Disposition"),
    'attachment; filename="w.pdf"',
  );
});

test("failure statuses pass through; network errors degrade to status null", async () => {
  const forbidden = await F.requestPdf(
    async () => response({ ok: false, status: 403 }),
    "x",
    { download: false, method: "HEAD" },
  );
  assert.equal(forbidden.ok, false);
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.header("Content-Type"), null);

  const offline = await F.requestPdf(
    async () => {
      throw new TypeError("fetch failed");
    },
    "x",
    { download: false, method: "HEAD" },
  );
  assert.equal(offline.ok, false);
  assert.equal(offline.status, null);
  await assert.rejects(() => offline.readBlob());
});

test("readBlob yields the body only on success", async () => {
  const result = await F.requestPdf(
    async () =>
      response({ body: new Blob(["%PDF-1.4"], { type: "application/pdf" }) }),
    "x",
    { download: true, method: "GET" },
  );
  assert.equal(result.ok, true);
  assert.equal(await (await result.readBlob()).text(), "%PDF-1.4");
});

test("attachment filenames are sanitized (no traversal, control chars, or quotes)", () => {
  assert.equal(
    F.filenameFromDisposition('attachment; filename="will-abc.pdf"', "id"),
    "will-abc.pdf",
  );
  assert.equal(
    F.filenameFromDisposition("attachment; filename=plain.pdf", "id"),
    "plain.pdf",
  );
  assert.equal(
    F.filenameFromDisposition(
      "attachment; filename*=UTF-8''wills%20list.pdf",
      "id",
    ),
    "wills list.pdf",
  );
  assert.equal(
    F.filenameFromDisposition('attachment; filename="../../etc/passwd"', "id"),
    "passwd.pdf",
  );
  assert.equal(
    F.filenameFromDisposition('attachment; filename="..\\..\\evil.pdf"', "id"),
    "evil.pdf",
  );
  assert.equal(
    F.filenameFromDisposition('attachment; filename="."', "id"),
    "will-id.pdf",
  );
  assert.equal(
    F.filenameFromDisposition('attachment; filename="a\u0000b.pdf"', "id"),
    "ab.pdf",
  );
  assert.equal(
    F.filenameFromDisposition("attachment; filename=report", "id"),
    "report.pdf",
  );
  assert.equal(F.filenameFromDisposition(null, "5f2b-1"), "will-5f2b-1.pdf");
  assert.equal(
    F.filenameFromDisposition(undefined, "../../etc"),
    "will-etc.pdf",
  );
  assert.equal(F.filenameFromDisposition(null, ""), "will-document.pdf");
  const long = F.filenameFromDisposition(
    `attachment; filename="${"x".repeat(200)}.pdf"`,
    "id",
  );
  assert.ok(long.length <= 84, `filename not length-capped: ${long.length}`);
});

test("saveBlob clicks a temporary anchor with download attr and revokes the URL", async () => {
  const revoked = [];
  const anchor = {
    href: "",
    download: "",
    rel: "",
    clicked: 0,
    inBody: false,
    removed: false,
    click() {
      this.clicked += 1;
    },
    remove() {
      this.removed = true;
    },
    setAttribute() {},
  };
  const doc = {
    createElement(tag) {
      assert.equal(tag, "a");
      return anchor;
    },
    body: {
      appendChild(el) {
        el.inBody = true;
      },
    },
  };

  F.saveBlob(doc, new Blob(["%PDF"]), "file.pdf", {
    createObjectURL: () => "blob:fake-1",
    revokeObjectURL: (url) => revoked.push(url),
    revokeAfterMs: 0,
  });

  assert.equal(anchor.clicked, 1);
  assert.equal(
    anchor.download,
    "file.pdf",
    "attachment filename drives the save dialog",
  );
  assert.equal(anchor.href, "blob:fake-1");
  assert.equal(anchor.rel, "noopener");
  assert.equal(anchor.inBody, true);
  assert.equal(
    anchor.removed,
    true,
    "temporary anchor is detached after the click",
  );

  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(revoked, ["blob:fake-1"]);
});
