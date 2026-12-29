import { CENTURY_UNKNOWN, QUERY_MAX_CHARS, SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT, defaultSort, isSortKey, type SortKey } from '../contracts.ts';

export class InvalidSearchInput extends Error {}
export interface SearchInput { q: string; parish: string | null; archive: string | null; century: number | 'unknown' | null; sort: SortKey; limit: number; cursor: string | null; id: string | null }

const allowed = new Set(['q', 'parish', 'archive', 'century', 'sort', 'limit', 'cursor', 'id']);
const control = /[\u0000-\u001f\u007f]/u;
function single(params: URLSearchParams, key: string): string | null {
  const all = params.getAll(key);
  if (all.length > 1) throw new InvalidSearchInput();
  return all[0] ?? null;
}
function filter(value: string | null): string | null {
  if (value === null || value === '') return null;
  const clean = value.trim();
  if (!clean || [...clean].length > 100 || control.test(clean)) throw new InvalidSearchInput();
  return clean;
}
export function parseSearchInput(url: URL): SearchInput {
  const p = url.searchParams;
  for (const key of p.keys()) if (!allowed.has(key)) throw new InvalidSearchInput();
  const q = (single(p, 'q') ?? '').trim().normalize('NFKC');
  if ([...q].length > QUERY_MAX_CHARS || control.test(q)) throw new InvalidSearchInput();
  const parish = filter(single(p, 'parish'));
  const archive = filter(single(p, 'archive'));
  const rawCentury = single(p, 'century');
  let century: SearchInput['century'] = null;
  if (rawCentury !== null && rawCentury !== '') {
    if (rawCentury === CENTURY_UNKNOWN) century = CENTURY_UNKNOWN;
    else if (/^[1-9][0-9]{0,2}$/.test(rawCentury)) century = Number(rawCentury);
    else throw new InvalidSearchInput();
  }
  const rawLimit = single(p, 'limit');
  const limit = rawLimit === null ? SEARCH_DEFAULT_LIMIT : Number(rawLimit);
  if (rawLimit !== null && !/^[1-9][0-9]*$/.test(rawLimit)) throw new InvalidSearchInput();
  if (!Number.isSafeInteger(limit) || limit > SEARCH_MAX_LIMIT) throw new InvalidSearchInput();
  const rawSort = single(p, 'sort');
  if (rawSort !== null && !isSortKey(rawSort)) throw new InvalidSearchInput();
  const id = single(p, 'id');
  if (id !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new InvalidSearchInput();
  if (id !== null && [...p.keys()].some(key => key !== 'id')) throw new InvalidSearchInput();
  const cursor = single(p, 'cursor');
  if (cursor !== null && (cursor.length < 10 || cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(cursor))) throw new InvalidSearchInput();
  return { q, parish, archive, century, sort: rawSort ?? defaultSort(q), limit, cursor, id };
}
