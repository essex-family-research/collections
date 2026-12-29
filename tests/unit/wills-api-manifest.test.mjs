import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateManifest } from '../../scripts/wills/manifest.mjs';
const sample=JSON.parse(readFileSync(new URL('../fixtures/wills/public-sample.json',import.meta.url),'utf8'));
test('approved sample manifest validates, including nullable fields',()=>{assert.equal(validateManifest(sample).length,8);});
test('ambiguous source, private key, and unstable century are rejected',()=>{
  const copy=()=>structuredClone(sample);
  const duplicate=copy(); duplicate.rows[1].sourceId=duplicate.rows[0].sourceId;
  assert.throws(()=>validateManifest(duplicate),/duplicate source/);
  const privateKey=copy(); privateKey.rows[0].r2Key='secret';
  assert.throws(()=>validateManifest(privateKey),/private field/);
  const century=copy(); century.rows[0].century=16;
  assert.throws(()=>validateManifest(century),/century mismatch/);
});
