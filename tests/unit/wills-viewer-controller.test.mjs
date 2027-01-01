import { test } from "node:test";
import assert from "node:assert/strict";

// Tasks 4.1–4.3: controller flows against a fully mocked environment —
// mocked fetch (the platform endpoint does not exist yet), mocked PDF.js,
// mocked panel. Verifies sign-in routing, distinct states, retry, session
// expiry, lazy PDF.js loading and the absence of private detail anywhere.
const CTRL = await import("../../src/scripts/viewer/controller.ts");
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

function makeInvoker() {
  const attrs = new Map();
  return {
    attrs,
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
  };
}

function fakePanel(state) {
  return (_doc, callbacks) => {
    const panel = {
      callbacks,
      invoker: null,
      openFlag: false,
      states: [],
      stageEl: {
        clientWidth: 640,
        canvas: null,
        querySelector: () => null,
        insertBefore(child) {
          panel.stageEl.canvas = child;
          return child;
        },
        prepend(child) {
          panel.stageEl.canvas = child;
        },
      },
      open(invoker) {
        panel.invoker = invoker;
        panel.openFlag = true;
      },
      setState(kind, options) {
        panel.states.push(options ? { kind, ...options } : { kind });
      },
      stage: () => panel.stageEl,
      close() {
        panel.openFlag = false;
      },
      isOpen: () => panel.openFlag,
      last: () => panel.states[panel.states.length - 1],
    };
    state.panels.push(panel);
    return panel;
  };
}

function goodPdfjs(pageCount = 3) {
  const log = { urls: [], destroyed: 0 };
  return {
    log,
    getDocument({ url }) {
      log.urls.push(url);
      return {
        promise: Promise.resolve({
          numPages: pageCount,
          getPage: async () => ({
            getViewport: ({ scale }) => ({
              width: 300 * scale,
              height: 150 * scale,
            }),
            render: () => ({ promise: Promise.resolve(), cancel() {} }),
          }),
          destroy: () => {
            log.destroyed += 1;
          },
        }),
        destroy: () => {
          log.destroyed += 1;
        },
      };
    },
  };
}

function rejectingPdfjs(error) {
  const log = { urls: [] };
  return {
    log,
    getDocument({ url }) {
      log.urls.push(url);
      return { promise: Promise.reject(error), destroy() {} };
    },
  };
}

function setup({ responses = [], pdfjs = null } = {}) {
  const state = {
    fetches: [],
    assigned: [],
    panels: [],
    saved: [],
    loads: 0,
    pdfjs,
  };
  const env = {
    fetchImpl: async (url, init) => {
      state.fetches.push({ url, init });
      if (responses.length === 0) throw new Error(`unexpected request: ${url}`);
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    loadPdfJs: async () => {
      state.loads += 1;
      if (state.pdfjs === null)
        throw new Error("PDF.js must not be loaded in this scenario");
      return state.pdfjs;
    },
    currentTarget: () =>
      "/wills?q=martha&parish=St+Margaret%27s&sort=surname-az",
    assign: (url) => state.assigned.push(url),
    doc: () => ({
      createElement: (tag) => {
        assert.equal(tag, "canvas");
        return {
          setAttribute() {},
          width: 0,
          height: 0,
          getContext: () => ({}),
        };
      },
    }),
    createPanel: fakePanel(state),
    saveBlob: (_doc, blob, filename) => state.saved.push({ filename, blob }),
  };
  const controller = CTRL.createWillViewerController(env);
  return { controller, state };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

test("guest View (401) opens the sign-in flow with a safe will/action/state return", async () => {
  const { controller, state } = setup({
    responses: [response({ ok: false, status: 401 })],
  });
  const invoker = makeInvoker();

  const pending = controller.activate({
    willId: "w-1",
    action: "view",
    invoker,
  });
  assert.equal(
    invoker.getAttribute("aria-busy"),
    "true",
    "control shows progress while loading",
  );
  await pending;
  assert.equal(
    invoker.getAttribute("aria-busy"),
    null,
    "busy marker cleared afterwards",
  );

  assert.equal(
    state.assigned.length,
    1,
    "guest is routed to the platform sign-in flow",
  );
  const url = new URL(state.assigned[0], "http://localhost");
  assert.equal(url.pathname, C.SIGN_IN_PATH);
  const returnTo = url.searchParams.get(C.SIGN_IN_RETURN_PARAM);
  assert.ok(
    returnTo.startsWith("/wills?"),
    `return must be a /wills path: ${returnTo}`,
  );
  assert.ok(
    !/^https?:/.test(returnTo),
    "external return targets are impossible",
  );
  assert.ok(
    !returnTo.startsWith("//"),
    "protocol-relative returns are impossible",
  );

  const parsed = new URL(returnTo, "http://localhost");
  assert.equal(parsed.searchParams.get("q"), "martha", "query preserved");
  assert.equal(
    parsed.searchParams.get("parish"),
    "St Margaret's",
    "filter preserved",
  );
  assert.equal(parsed.searchParams.get("sort"), "surname-az", "sort preserved");
  assert.equal(parsed.searchParams.get("will"), "w-1", "Will preserved");
  assert.equal(parsed.searchParams.get("action"), "view", "action preserved");

  assert.equal(
    state.panels.length,
    0,
    "guests go straight to sign-in — no viewer panel",
  );
  assert.equal(state.loads, 0, "PDF.js must stay unloaded for guests");
  assert.equal(state.fetches[0].init.method, "HEAD");
  assert.match(state.fetches[0].url, /^\/collections\/api\/wills\/w-1\/pdf\?download=0$/);
});

test("guest Download (401) routes to sign-in with action=download and download=1 request", async () => {
  const { controller, state } = setup({
    responses: [response({ ok: false, status: 401 })],
  });
  await controller.activate({
    willId: "w-1",
    action: "download",
    invoker: makeInvoker(),
  });

  assert.equal(state.assigned.length, 1);
  const returnTo = new URL(
    state.assigned[0],
    "http://localhost",
  ).searchParams.get("returnTo");
  assert.equal(
    new URL(returnTo, "http://localhost").searchParams.get("action"),
    "download",
  );
  assert.match(state.fetches[0].url, /download=1$/);
  assert.equal(state.fetches[0].init.method, "GET");
  assert.equal(state.loads, 0, "Download never needs PDF.js");
  assert.equal(state.panels.length, 0);
});

test("403 renders the distinct forbidden state without sign-in or retry", async () => {
  const { controller, state } = setup({
    responses: [response({ ok: false, status: 403 })],
  });
  await controller.activate({
    willId: "w-1",
    action: "view",
    invoker: makeInvoker(),
  });

  assert.equal(state.panels.length, 1);
  assert.ok(state.panels[0].isOpen(), "failure states open the panel");
  assert.equal(state.panels[0].last().kind, "forbidden");
  assert.equal(state.assigned.length, 0, "403 must not bounce to sign-in");
  assert.equal(state.loads, 0, "no PDF.js on an authorization failure");
});

test("404 renders the distinct missing state", async () => {
  const { controller, state } = setup({
    responses: [response({ ok: false, status: 404 })],
  });
  await controller.activate({
    willId: "w-1",
    action: "view",
    invoker: makeInvoker(),
  });

  assert.equal(state.panels[0].last().kind, "missing");
  assert.equal(state.assigned.length, 0);
});

test("503 renders the retryable state and Retry re-requests the endpoint", async () => {
  const { controller, state } = setup({
    responses: [
      response({ ok: false, status: 503 }),
      response({ ok: false, status: 503 }),
    ],
  });
  await controller.activate({
    willId: "w-1",
    action: "view",
    invoker: makeInvoker(),
  });

  const panel = state.panels[0];
  assert.equal(panel.last().kind, "unavailable");
  assert.equal(state.fetches.length, 1);

  await panel.callbacks.onRetry();
  await flush();
  assert.equal(
    state.fetches.length,
    2,
    "retry performs a fresh endpoint request",
  );
  assert.equal(
    panel.last().kind,
    "unavailable",
    "still failing keeps the retryable state",
  );
  assert.equal(
    state.assigned.length,
    0,
    "temporary failure never forces sign-in",
  );
  assert.equal(state.loads, 0, "503 never reaches PDF.js");
});

test("denial after a successful preflight (session expiry) offers sign-in in the panel", async () => {
  const { controller, state } = setup({
    responses: [response({ ok: true, status: 200 })],
    pdfjs: rejectingPdfjs({
      name: "ResponseException",
      status: 401,
      message:
        'Unexpected server response (401) while retrieving PDF "https://internal.example/private/abc123-key.pdf".',
    }),
  });
  await controller.activate({
    willId: "w-1",
    action: "view",
    invoker: makeInvoker(),
  });

  assert.equal(
    state.loads,
    1,
    "PDF.js loads only after the preflight succeeds",
  );
  assert.equal(
    state.assigned.length,
    0,
    "expiry offers sign-in, it does not auto-navigate",
  );

  const panel = state.panels[0];
  assert.equal(panel.last().kind, "session-expired");
  assert.ok(
    panel.last().signInUrl.startsWith("/sign-in?returnTo="),
    panel.last().signInUrl,
  );
  const returnTo = new URL(
    panel.last().signInUrl,
    "http://localhost",
  ).searchParams.get("returnTo");
  assert.equal(
    new URL(returnTo, "http://localhost").searchParams.get("will"),
    "w-1",
  );

  // No private URL/key detail may reach the UI layer.
  const rendered = JSON.stringify(panel.states);
  assert.ok(
    !rendered.includes("internal.example"),
    "internal URL leaked into UI state",
  );
  assert.ok(!rendered.includes("abc123"), "storage key leaked into UI state");
  assert.ok(
    !/r2|storage/i.test(rendered),
    "storage detail leaked into UI state",
  );
});

test("PDF.js status recovered from the message fallback classifies correctly", async () => {
  const { controller, state } = setup({
    responses: [response({ ok: true, status: 200 })],
    pdfjs: rejectingPdfjs(
      new Error(
        'Unexpected server response (503) while retrieving PDF "https://x/y.pdf".',
      ),
    ),
  });
  await controller.activate({
    willId: "w-1",
    action: "view",
    invoker: makeInvoker(),
  });
  assert.equal(state.panels[0].last().kind, "unavailable");
  assert.ok(!JSON.stringify(state.panels[0].states).includes("https://x"));
});

test("status-less load failures are retryable; Retry reloads PDF.js", async () => {
  const { controller, state } = setup({
    responses: [
      response({ ok: true, status: 200 }),
      response({ ok: true, status: 200 }),
    ],
    pdfjs: rejectingPdfjs(new Error("network down")),
  });
  await controller.activate({
    willId: "w-1",
    action: "view",
    invoker: makeInvoker(),
  });

  const panel = state.panels[0];
  assert.equal(panel.last().kind, "unavailable");
  assert.equal(state.loads, 1);

  await panel.callbacks.onRetry();
  await flush();
  assert.equal(state.loads, 2, "retry re-attempts the lazy PDF.js load");
  assert.equal(state.fetches.length, 2, "retry re-preflights first");
  assert.equal(panel.last().kind, "unavailable");
});

test("authorized View renders page 1 and downloads stay available (same-origin URL)", async () => {
  const pdfjs = goodPdfjs(3);
  const { controller, state } = setup({
    responses: [response({ ok: true, status: 200 })],
    pdfjs,
  });
  await controller.activate({
    willId: "w-1",
    action: "view",
    invoker: makeInvoker(),
  });
  await flush();

  assert.equal(state.loads, 1, "PDF.js loaded exactly once, lazily");
  assert.equal(state.fetches[0].url, C.pdfEndpointUrl("w-1", false));
  assert.equal(
    pdfjs.log.urls[0],
    C.pdfEndpointUrl("w-1", false),
    "PDF.js fetches the contract URL",
  );
  assert.ok(
    !pdfjs.log.urls[0].includes("://"),
    "never an absolute/external URL",
  );

  const panel = state.panels[0];
  assert.deepEqual(panel.states, [
    { kind: "loading" },
    { kind: "ready", pageNumber: 1, pageCount: 3 },
  ]);
  assert.equal(state.assigned.length, 0);

  // Closing the panel tears the document down (abort/destroy).
  panel.callbacks.onClose();
  await flush();
  assert.ok(pdfjs.log.destroyed >= 1, "PDF.js task destroyed on close");
});

test("HEAD 405 (contract drift) falls back to loading instead of locking members out", async () => {
  const pdfjs = goodPdfjs(1);
  const { controller, state } = setup({
    responses: [response({ ok: false, status: 405 })],
    pdfjs,
  });
  await controller.activate({
    willId: "w-1",
    action: "view",
    invoker: makeInvoker(),
  });
  await flush();

  assert.equal(state.loads, 1);
  assert.equal(state.panels[0].last().kind, "ready");
});

test("Download success: preparing → saved, filename from Content-Disposition", async () => {
  const { controller, state } = setup({
    responses: [
      response({
        ok: true,
        status: 200,
        headers: { "Content-Disposition": 'attachment; filename="will-x.pdf"' },
        body: new Blob(["%PDF-1.4"], { type: "application/pdf" }),
      }),
    ],
  });
  await controller.activate({
    willId: "w-1",
    action: "download",
    invoker: makeInvoker(),
  });

  const panel = state.panels[0];
  assert.ok(panel.isOpen());
  assert.deepEqual(
    panel.states.map((entry) => entry.kind),
    ["preparing", "saved"],
  );
  assert.equal(state.saved.length, 1);
  assert.equal(state.saved[0].filename, "will-x.pdf");
  assert.equal(state.loads, 0, "Download never loads PDF.js");
  assert.equal(state.assigned.length, 0);
});

test("Download network failure is a retryable state, not sign-in", async () => {
  const { controller, state } = setup({
    responses: [new TypeError("fetch failed")],
  });
  await controller.activate({
    willId: "w-1",
    action: "download",
    invoker: makeInvoker(),
  });

  assert.equal(state.panels[0].last().kind, "unavailable");
  assert.equal(
    state.assigned.length,
    0,
    "network errors must never force sign-in",
  );
});

test("invalid activations are ignored before any request", async () => {
  const { controller, state } = setup();
  await controller.activate({
    willId: "",
    action: "view",
    invoker: makeInvoker(),
  });
  await controller.activate({
    willId: "w-1",
    action: "print",
    invoker: makeInvoker(),
  });
  await controller.activate({
    willId: "w-1",
    action: undefined,
    invoker: makeInvoker(),
  });

  assert.equal(state.fetches.length, 0);
  assert.equal(state.panels.length, 0);
  assert.equal(state.loads, 0);
});
