import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import {
  requireMember,
  verifyIdentity,
  IDENTITY_AUDIENCE,
} from "../../src/lib/wills/server/identity.ts";

const SECRET = ["test","only","hmac","fixture","value"].join("-");
const NOW = 1_700_000_000_000; // fixed clock, ms
const NOW_SEC = NOW / 1000;

function nonce() {
  return randomBytes(16).toString("hex"); // 32 chars: within 16..128
}

function claims(overrides = {}) {
  return {
    sub: "user-123",
    role: "member",
    aud: IDENTITY_AUDIENCE,
    iat: NOW_SEC - 10,
    exp: NOW_SEC + 50, // lifetime exactly 60s
    nonce: nonce(),
    ...overrides,
  };
}

function sign(value, secret = SECRET) {
  const header = Buffer.from(JSON.stringify(value)).toString("base64url");
  const signature = createHmac("sha256", secret)
    .update(`v1.${header}`)
    .digest("base64url");
  return { header, signature };
}

function signedRequest(value, { secret = SECRET, header, signature } = {}) {
  const signed = header && signature ? { header, signature } : sign(value, secret);
  return new Request("https://collections.test/api/wills/search", {
    headers: {
      "x-essex-identity": signed.header,
      "x-essex-signature": signed.signature,
    },
  });
}

const env = { WILLS_IDENTITY_HMAC_SECRET: SECRET };

test("valid member and owner identities verify within the 60s window", async () => {
  for (const role of ["member", "owner"]) {
    const identity = await verifyIdentity(
      signedRequest(claims({ role })),
      env,
      NOW,
    );
    assert.ok(identity, `${role} identity must verify`);
    assert.equal(identity.sub, "user-123");
    assert.equal(identity.role, role);
    assert.equal(identity.aud, IDENTITY_AUDIENCE);
    assert.equal(identity.exp - identity.iat, 60);
  }
});

test("a mildly future iat (<=5s skew) is accepted; beyond that is rejected", async () => {
  const ok = await verifyIdentity(
    signedRequest(claims({ iat: NOW_SEC + 5, exp: NOW_SEC + 65 })),
    env,
    NOW,
  );
  assert.ok(ok, "iat exactly 5s in the future is accepted");
  const bad = await verifyIdentity(
    signedRequest(claims({ iat: NOW_SEC + 6, exp: NOW_SEC + 66 })),
    env,
    NOW,
  );
  assert.equal(bad, null, "iat 6s in the future must be rejected");
});

test("fails closed: missing secret, empty secret, missing headers, direct host", async () => {
  const request = signedRequest(claims());
  assert.equal(await verifyIdentity(request, {}, NOW), null, "no secret");
  assert.equal(
    await verifyIdentity(request, { WILLS_IDENTITY_HMAC_SECRET: "" }, NOW),
    null,
    "empty secret",
  );
  const direct = new Request("https://collections.test/api/wills/search");
  assert.equal(await verifyIdentity(direct, env, NOW), null, "direct host, no headers");
  const sigOnly = new Request("https://collections.test/api/wills/search", {
    headers: { "x-essex-signature": sign(claims()).signature },
  });
  assert.equal(await verifyIdentity(sigOnly, env, NOW), null, "signature without identity");
  const idOnly = new Request("https://collections.test/api/wills/search", {
    headers: { "x-essex-identity": sign(claims()).header },
  });
  assert.equal(await verifyIdentity(idOnly, env, NOW), null, "identity without signature");
});

test("tampered signature or tampered claims are rejected", async () => {
  const value = claims();
  const good = sign(value);
  const flipped = good.signature[0] === "A" ? "B" : "A";
  const badSig = new Request("https://collections.test/x", {
    headers: {
      "x-essex-identity": good.header,
      "x-essex-signature": flipped + good.signature.slice(1),
    },
  });
  assert.equal(await verifyIdentity(badSig, env, NOW), null);

  // Re-sign a mutated payload with the wrong key.
  const wrongKey = sign(claims(), "another-secret");
  const wrongKeyRequest = new Request("https://collections.test/x", {
    headers: {
      "x-essex-identity": wrongKey.header,
      "x-essex-signature": wrongKey.signature,
    },
  });
  assert.equal(await verifyIdentity(wrongKeyRequest, env, NOW), null);

  // Signature computed over a different input (missing the v1. prefix).
  const header = sign(value).header;
  const unprefixed = createHmac("sha256", SECRET).update(header).digest("base64url");
  const unprefixedRequest = new Request("https://collections.test/x", {
    headers: { "x-essex-identity": header, "x-essex-signature": unprefixed },
  });
  assert.equal(await verifyIdentity(unprefixedRequest, env, NOW), null);
});

test("claim boundaries: audience, lifetime, expiry, role, nonce", async () => {
  const rejected = [
    claims({ aud: "collections-other" }), // wrong audience
    claims({ iat: NOW_SEC - 61, exp: NOW_SEC - 1 }), // lifetime 60s but expired
    claims({ iat: NOW_SEC - 70, exp: NOW_SEC - 10 }), // expired
    claims({ iat: NOW_SEC - 10, exp: NOW_SEC + 51 }), // lifetime 61s > 60
    claims({ iat: NOW_SEC, exp: NOW_SEC }), // exp <= iat
    claims({ role: "admin" }), // unknown role
    claims({ role: "guest" }),
    claims({ nonce: randomBytes(7).toString("hex") }), // 14 chars < 16
    claims({ nonce: randomBytes(65).toString("hex") }), // 130 chars > 128
    claims({ nonce: "short" }),
    claims({ sub: "" }),
    claims({ sub: "x".repeat(129) }),
  ];
  for (const value of rejected) {
    const identity = await verifyIdentity(signedRequest(value), env, NOW);
    assert.equal(identity, null, `must reject ${JSON.stringify(value)}`);
  }
  const boundaryNonce = "n".repeat(128);
  const ok = await verifyIdentity(signedRequest(claims({ nonce: boundaryNonce })), env, NOW);
  assert.ok(ok, "128-char nonce is allowed");
});

test("malformed identity headers never throw and never authorize", async () => {
  const hostile = [
    "not-base64url!!!",
    Buffer.from("not json").toString("base64url"),
    Buffer.from("[1,2,3]").toString("base64url"),
    Buffer.from('"string"').toString("base64url"),
    Buffer.from(JSON.stringify(null)).toString("base64url"),
    "",
  ];
  for (const header of hostile) {
    const request = new Request("https://collections.test/x", {
      headers: { "x-essex-identity": header, "x-essex-signature": "AAAA" },
    });
    assert.equal(await verifyIdentity(request, env, NOW), null, `header ${header}`);
  }
});

test("nonce replay is rejected on second use", async () => {
  const value = claims();
  const first = await verifyIdentity(signedRequest(value), env, NOW);
  assert.ok(first, "first use verifies");
  const second = await verifyIdentity(signedRequest(value), env, NOW);
  assert.equal(second, null, "replayed nonce must be rejected");
});

test("requireMember returns a 401 no-store JSON response for guests", async () => {
  const guest = new Request("https://collections.test/api/wills/facets");
  const result = await requireMember(guest, env, NOW);
  assert.ok(result instanceof Response, "guest gets a Response");
  assert.equal(result.status, 401);
  assert.equal(result.headers.get("Cache-Control"), "no-store");
  assert.equal(result.headers.get("X-Content-Type-Options"), "nosniff");
  const body = await result.json();
  assert.equal(body.error.code, "unauthorized");

  const member = await requireMember(signedRequest(claims()), env, NOW);
  assert.ok(member && !(member instanceof Response), "member gets the identity");
  assert.equal(member.sub, "user-123");
});
