/**
 * Catalogue read model over the reader member views (migration 003:
 * `collections.wills_member_catalogue` / `collections.wills_member_revisions`).
 * The reader role behind WILLS_READER_DATABASE_URL holds SELECT on those
 * views only — published rows, no draft rows, no source_* columns, and no
 * direct table access (legacy grants revoked by migration 004). The
 * `state = 'published'` filters below stay as defence in depth.
 */
import { neon } from '@neondatabase/serverless';
import type { FacetsResponse, PublicWill, SearchResponse } from '../contracts.ts';
import { encodeCursor, type PageCursor } from './cursor.ts';
import type { SearchInput } from './input.ts';
import { InvalidSearchInput } from './input.ts';

export interface Db { query: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]> }
let activeQueries = 0;
export function dbFromUrl(url: string): Db {
  const sql = neon(url);
  return { query: async (statement, params = []) => {
    if (activeQueries >= 8) throw new Error('Search capacity exceeded');
    activeQueries++;
    try { return await sql.query(statement, params, { fetchOptions: { signal: AbortSignal.timeout(2500) } }); }
    finally { activeQueries--; }
  } };
}
const publicColumns = 'id, surname, first_name AS "firstName", year, century, parish, occupation, county, archive, reference, has_pdf AS "hasPdf", lower(surname) AS surname_sort';
function escapeLike(q: string): string { return q.replace(/[\\%_]/g, '\\$&'); }
const scoreSql = `CASE
  WHEN $2 = '' THEN 0
  WHEN lower(coalesce(reference,'')) = $2 OR lower(trim(coalesce(first_name,'') || ' ' || surname)) = $2 OR lower(surname || ', ' || coalesce(first_name,'')) = $2 OR lower(trim(surname || ' ' || coalesce(first_name,''))) = $2 THEN 100
  WHEN lower(surname) = $2 THEN 90
  WHEN lower(coalesce(first_name,'')) = $2 THEN 85
  WHEN lower(coalesce(reference,'')) LIKE $3 ESCAPE '\\' THEN 75
  WHEN lower(surname) LIKE $3 ESCAPE '\\' THEN 70
  WHEN lower(coalesce(first_name,'')) LIKE $3 ESCAPE '\\' THEN 65
  WHEN lower(coalesce(parish,'')) LIKE $3 ESCAPE '\\' THEN 55
  WHEN lower(coalesce(archive,'')) LIKE $3 ESCAPE '\\' THEN 50
  WHEN lower(coalesce(reference,'')) LIKE $4 ESCAPE '\\' OR lower(surname) LIKE $4 ESCAPE '\\' OR lower(coalesce(first_name,'')) LIKE $4 ESCAPE '\\' OR lower(trim(coalesce(first_name,'') || ' ' || surname)) LIKE $4 ESCAPE '\\' OR lower(surname || ', ' || coalesce(first_name,'')) LIKE $4 ESCAPE '\\' THEN 40
  WHEN lower(coalesce(parish,'')) LIKE $4 ESCAPE '\\' OR lower(coalesce(occupation,'')) LIKE $4 ESCAPE '\\' OR lower(coalesce(archive,'')) LIKE $4 ESCAPE '\\' OR lower(coalesce(county,'')) LIKE $4 ESCAPE '\\' THEN 30
  ELSE 10 + 20 * greatest(similarity(surname,$2),similarity(coalesce(first_name,''),$2),similarity(coalesce(parish,''),$2),similarity(coalesce(county,''),$2)) END`;
const matchingSql = `WITH scored AS MATERIALIZED (
 SELECT ${publicColumns}, ${scoreSql} AS score
 FROM collections.wills_member_catalogue
 WHERE revision = $1 AND state = 'published'
 AND ($5::text IS NULL OR parish = $5) AND ($6::text IS NULL OR archive = $6)
 AND ($7::text IS NULL OR ($7 = 'unknown' AND century IS NULL) OR ($7 <> 'unknown' AND century = nullif($7,'unknown')::int))
 AND ($2 = '' OR lower(coalesce(reference,'')) LIKE $4 ESCAPE '\\' OR lower(surname) LIKE $4 ESCAPE '\\' OR lower(coalesce(first_name,'')) LIKE $4 ESCAPE '\\' OR lower(coalesce(parish,'')) LIKE $4 ESCAPE '\\' OR lower(coalesce(occupation,'')) LIKE $4 ESCAPE '\\' OR lower(coalesce(archive,'')) LIKE $4 ESCAPE '\\' OR lower(coalesce(county,'')) LIKE $4 ESCAPE '\\' OR lower(trim(coalesce(first_name,'') || ' ' || surname)) LIKE $4 ESCAPE '\\' OR lower(surname || ', ' || coalesce(first_name,'')) LIKE $4 ESCAPE '\\'
      OR ($8::boolean AND (lower(surname) % $2 OR lower(coalesce(first_name,'')) % $2 OR lower(coalesce(parish,'')) % $2 OR lower(coalesce(county,'')) % $2)))
)`;
const order: Record<SearchInput['sort'], { clause: string; after: string }> = {
  relevance: { clause: 'score DESC, lower(surname) ASC, id ASC', after: '(score < $9 OR (score = $9 AND (lower(surname) > $10 OR (lower(surname) = $10 AND id > $11::uuid))))' },
  'surname-az': { clause: 'lower(surname) ASC, id ASC', after: '(lower(surname) > $10 OR (lower(surname) = $10 AND id > $11::uuid))' },
  'surname-za': { clause: 'lower(surname) DESC, id ASC', after: '(lower(surname) < $10 OR (lower(surname) = $10 AND id > $11::uuid))' },
  'year-asc': { clause: 'coalesce(year,2147483647) ASC, id ASC', after: '(coalesce(year,2147483647) > coalesce($12::int,2147483647) OR (coalesce(year,2147483647) = coalesce($12::int,2147483647) AND id > $11::uuid))' },
  'year-desc': { clause: 'coalesce(-year,2147483647) ASC, id ASC', after: '(coalesce(-year,2147483647) > coalesce(-$12::int,2147483647) OR (coalesce(-year,2147483647) = coalesce(-$12::int,2147483647) AND id > $11::uuid))' },
};
function rowToWill(row: Record<string, unknown>): PublicWill {
  return { id: String(row.id), surname: String(row.surname), firstName: row.firstName as string | null, year: row.year as number | null, century: row.century as number | null, parish: row.parish as string | null, occupation: row.occupation as string | null, county: row.county as string | null, archive: row.archive as string | null, reference: row.reference as string | null, hasPdf: Boolean(row.hasPdf) };
}
export async function activeRevision(db: Db): Promise<number> {
  const rows = await db.query('SELECT revision FROM collections.wills_member_revisions WHERE status = $1 ORDER BY revision DESC LIMIT 1', ['active']);
  return rows.length ? Number(rows[0].revision) : 0;
}
export async function search(db: Db, input: SearchInput, fingerprint: string, cursor: PageCursor | null): Promise<SearchResponse> {
  const active = await activeRevision(db);
  if (input.id) {
    if (!active) return { items: [], nextCursor: null, total: 0 };
    const found = await db.query(`SELECT ${publicColumns} FROM collections.wills_member_catalogue WHERE revision = $1 AND id = $2::uuid AND state = 'published' LIMIT 1`, [active, input.id]);
    return { items: found.map(rowToWill), nextCursor: null, total: found.length };
  }
  const revision = cursor?.revision ?? active;
  if (cursor) {
    const rows = await db.query('SELECT 1 FROM collections.wills_member_revisions WHERE revision = $1 AND status IN ($2,$3)', [revision, 'active', 'previous']);
    if (!rows.length) throw new InvalidSearchInput();
  }
  if (!revision) return { items: [], nextCursor: null, total: 0 };
  const q = input.q.toLocaleLowerCase('en');
  const params: unknown[] = [revision, q, `${escapeLike(q)}%`, `%${escapeLike(q)}%`, input.parish, input.archive, input.century === null ? null : String(input.century), [...q].length >= 4, cursor?.score ?? null, cursor?.surname ?? null, cursor?.id ?? null, cursor?.year ?? null, input.limit + 1];
  const totalRows = await db.query(`${matchingSql} SELECT count(*)::int AS total FROM scored`, params.slice(0,8));
  const sort = order[input.sort];
  // Without a cursor the $9-$12 keyset params are unreferenced; sending
  // them makes PostgreSQL fail with "could not determine data type of
  // parameter" (verified against a real PostgreSQL), so only send the
  // parameters the statement actually uses.
  const rows = cursor
    ? await db.query(`${matchingSql} SELECT * FROM scored WHERE ${sort.after} ORDER BY ${sort.clause} LIMIT $13`, params)
    : await db.query(`${matchingSql} SELECT * FROM scored ORDER BY ${sort.clause} LIMIT $9`, [...params.slice(0,8), input.limit + 1]);
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  const nextCursor = rows.length > input.limit && last ? encodeCursor({ v: 1, revision, fingerprint, score: Number(last.score), surname: String(last.surname_sort), year: last.year === null ? null : Number(last.year), id: String(last.id) }) : null;
  return { items: page.map(rowToWill), nextCursor, total: Number(totalRows[0]?.total ?? 0) };
}
export async function explainSearch(db: Db, input: SearchInput): Promise<Record<string, unknown>[]> {
  const revision = await activeRevision(db);
  const q = input.q.toLocaleLowerCase('en');
  return db.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${matchingSql} SELECT * FROM scored ORDER BY ${order[input.sort].clause} LIMIT $9`, [revision, q, `${escapeLike(q)}%`, `%${escapeLike(q)}%`, input.parish, input.archive, input.century === null ? null : String(input.century), [...q].length >= 4, input.limit]);
}
export async function facets(db: Db): Promise<FacetsResponse> {
  const revision = await activeRevision(db);
  if (!revision) return { parish: [], archive: [], century: [] };
  const rows = await db.query(`WITH published AS (SELECT parish,archive,century FROM collections.wills_member_catalogue WHERE revision = $1 AND state = 'published')
    SELECT 'parish' AS facet, parish AS value, count(*)::int AS count FROM published WHERE parish IS NOT NULL GROUP BY parish
    UNION ALL SELECT 'archive', archive, count(*)::int FROM published WHERE archive IS NOT NULL GROUP BY archive
    UNION ALL SELECT 'century', coalesce(century::text,'unknown'), count(*)::int FROM published GROUP BY century`, [revision]);
  const result: FacetsResponse = { parish: [], archive: [], century: [] };
  for (const row of rows) {
    const facet = row.facet as keyof FacetsResponse;
    if (facet in result) result[facet].push({ value: String(row.value), count: Number(row.count) });
  }
  for (const values of Object.values(result)) values.sort((a: {value:string},b: {value:string}) => a.value.localeCompare(b.value));
  return result;
}
