import { readFileSync } from 'node:fs';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATES = new Set(['published', 'draft']);
const PUBLIC_FIELDS = new Set(['id','sourceId','surname','firstName','year','century','parish','occupation','county','archive','reference','state','hasPdf']);
const SOURCE_FIELDS = new Set(['archive','reference','sourceRecordId']);
const nullable = ['firstName','parish','occupation','county','archive','reference'];
function validText(value, max = 250) { return typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value); }
export function validateManifest(input) {
  if (!input || typeof input !== 'object' || !Array.isArray(input.rows)) throw new Error('Invalid manifest envelope');
  if (input.rows.length > 100000) throw new Error('Manifest exceeds 100000 rows');
  const ids = new Set(); const sources = new Set();
  for (const [index,row] of input.rows.entries()) {
    if (!row || typeof row !== 'object' || Object.keys(row).some(k => !PUBLIC_FIELDS.has(k))) throw new Error(`Row ${index}: unknown or private field`);
    if (!UUID.test(row.id ?? '') || ids.has(row.id)) throw new Error(`Row ${index}: invalid or duplicate UUID`);
    ids.add(row.id);
    if (!row.sourceId || typeof row.sourceId !== 'object' || Object.keys(row.sourceId).some(k => !SOURCE_FIELDS.has(k))) throw new Error(`Row ${index}: invalid source identity`);
    const source = ['archive','reference','sourceRecordId'].map(k => row.sourceId[k]);
    if (source.some(v => !validText(v))) throw new Error(`Row ${index}: incomplete source identity`);
    const identity = JSON.stringify(source.map(v => v.trim().toLowerCase()));
    if (sources.has(identity)) throw new Error(`Row ${index}: ambiguous duplicate source identity`);
    sources.add(identity);
    if (!validText(row.surname) || !STATES.has(row.state) || typeof row.hasPdf !== 'boolean') throw new Error(`Row ${index}: required field invalid`);
    for (const key of nullable) if (row[key] !== null && row[key] !== undefined && !validText(row[key])) throw new Error(`Row ${index}: ${key} invalid`);
    if (row.year !== null && row.year !== undefined && (!Number.isInteger(row.year) || row.year < 1 || row.year > 9999)) throw new Error(`Row ${index}: year invalid`);
    const century = row.year == null ? null : Math.floor((row.year - 1) / 100) + 1;
    if (row.century !== undefined && row.century !== century) throw new Error(`Row ${index}: century mismatch`);
  }
  return input.rows;
}
export function readManifest(path) { return validateManifest(JSON.parse(readFileSync(path,'utf8'))); }
