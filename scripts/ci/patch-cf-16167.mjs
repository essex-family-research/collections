#!/usr/bin/env node

/**
 * Temporary, fail-closed compatibility patch for Cloudflare cf 1.4.0 / #16167.
 * The patch changes only the Dashboard preflight input: a remote service
 * binding's explicit API-default environment="production" is equivalent to
 * an omitted local environment when every other field on that binding is
 * exactly equal. The published strict comparator still checks the full config.
 */
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const cfRoot = join(root, "node_modules/cf");
const packageJson = JSON.parse(await readFile(join(cfRoot, "package.json"), "utf8"));

// A later official cf version must not receive this source-specific patch.
if (packageJson.version !== "1.4.0") {
  console.log(`cf ${packageJson.version}: #16167 compatibility patch not applied (pinned patch targets 1.4.0 only)`);
  process.exit(0);
}

const files = (await readdir(join(cfRoot, "dist"))).filter((name) => /^upload-error-[\w-]+\.mjs$/.test(name));
if (files.length !== 1) throw new Error(`Expected one cf 1.4.0 upload-error bundle; found ${files.length}`);
const bundlePath = join(cfRoot, "dist", files[0]);
let source = await readFile(bundlePath, "utf8");

async function verifyComparator(bundle) {
  const { __compareDashboardConfigForTests16167: compare } = await import(pathToFileURL(bundle));
  const remote = { name: "collections", services: [{ binding: "STUDIO", service: "editorial-studio-preview", environment: "production" }] };
  const local = { name: "collections", services: [{ binding: "STUDIO", service: "editorial-studio-preview" }] };
  const equivalent = compare(remote, local);
  if (equivalent.diff !== null || !equivalent.nonDestructive) {
    throw new Error("cf published comparator did not normalize the API-default production environment");
  }
  const changed = compare(remote, { ...local, services: [{ ...local.services[0], service: "different-worker" }] });
  if (changed.diff === null || changed.nonDestructive) {
    throw new Error("cf published comparator stopped rejecting a changed service target");
  }
}

const helperMarker = "function normalizeDefaultServiceEnvironment16167(";
const exportMarker = "__compareDashboardConfigForTests16167";
if (source.includes(helperMarker) && source.includes(exportMarker)) {
  await verifyComparator(bundlePath);
  console.log("cf 1.4.0: #16167 compatibility patch already applied");
  process.exit(0);
}

const expectedSha256 = "8516f1a4472e48f57c0a1e6371026b0ae1578914e67b1aad95f15c365591452f";
const actualSha256 = createHash("sha256").update(source).digest("hex");
if (actualSha256 !== expectedSha256) {
  throw new Error(`Unrecognized cf 1.4.0 upload-error bundle (${actualSha256}); refusing to patch unknown comparator source`);
}

const comparatorAnchor = "function px(e,t){var n=ic(t.workers_dev,t.preview_urls,t.routes??[]),r={...structuredClone(t),workers_dev:n.workers_dev,preview_urls:n.preview_urls,observability:vx(t.observability),routes:t.routes?.map(hx)};let i=(_x(r),r.assets&&={binding:r.assets.binding},r),a=Ca(mx(yx(e,i)),mx(i));return{diff:a,nonDestructive:wa(a)}}";
const comparatorReplacement = `function normalizeDefaultServiceEnvironment16167(remote,local){if(!Array.isArray(remote.services)||!Array.isArray(local.services)||remote.services.length!==local.services.length)return remote;let rc=new Map,lc=new Map;for(let s of remote.services){if(!s||typeof s.binding!==\"string\")return remote;rc.set(s.binding,(rc.get(s.binding)||0)+1)}for(let s of local.services){if(!s||typeof s.binding!==\"string\")return remote;lc.set(s.binding,(lc.get(s.binding)||0)+1)}let out={...remote,services:remote.services.map(s=>{if(s.environment!==\"production\"||rc.get(s.binding)!==1||lc.get(s.binding)!==1)return s;let target=local.services.find(x=>x.binding===s.binding);if(!target||Object.hasOwn(target,\"environment\"))return s;let{environment,...withoutEnvironment}=s;if(bx(withoutEnvironment)!==bx(target))return s;return withoutEnvironment})};return out}function px(e,t){var n=ic(t.workers_dev,t.preview_urls,t.routes??[]),r={...structuredClone(t),workers_dev:n.workers_dev,preview_urls:n.preview_urls,observability:vx(t.observability),routes:t.routes?.map(hx)};let i=(_x(r),r.assets&&={binding:r.assets.binding},r),o=normalizeDefaultServiceEnvironment16167(mx(e),i),a=Ca(mx(yx(o,i)),mx(i));return{diff:a,nonDestructive:wa(a)}}`;
if (!source.includes(comparatorAnchor)) throw new Error("Published cf comparator anchor was not found; refusing a partial patch");
source = source.replace(comparatorAnchor, comparatorReplacement);
source += `\nexport{px as ${exportMarker}};\n`;
await writeFile(bundlePath, source);

// Re-read the installed file and execute its exported, published comparator.
const installed = await readFile(bundlePath, "utf8");
if (!installed.includes(helperMarker) || !installed.includes(exportMarker)) {
  throw new Error("cf #16167 patch did not persist; refusing to continue npm install");
}
await verifyComparator(bundlePath);
console.log("Applied fail-closed cf@1.4.0 #16167 default-production preflight normalization");
