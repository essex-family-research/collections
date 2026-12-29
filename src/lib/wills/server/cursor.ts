import type { SearchInput } from './input.ts';
import { InvalidSearchInput } from './input.ts';

export interface PageCursor { v: 1; revision: number; fingerprint: string; score: number; surname: string; year: number | null; id: string }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromBase64Url(value: string): Uint8Array {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
export function encodeCursor(value: PageCursor): string { return base64Url(encoder.encode(JSON.stringify(value))); }
export function decodeCursor(value: string, fingerprint: string): PageCursor {
  try {
    const raw: unknown = JSON.parse(decoder.decode(fromBase64Url(value)));
    if (!raw || typeof raw !== 'object') throw new Error();
    const c = raw as Record<string, unknown>;
    if (c.v !== 1 || !Number.isSafeInteger(c.revision) || Number(c.revision) < 1 || c.fingerprint !== fingerprint || !Number.isFinite(c.score) || typeof c.surname !== 'string' || c.surname.length > 200 || (c.year !== null && (!Number.isInteger(c.year) || Number(c.year) < 1)) || typeof c.id !== 'string' || !UUID.test(c.id)) throw new Error();
    return c as unknown as PageCursor;
  } catch { throw new InvalidSearchInput(); }
}
export async function searchFingerprint(input: SearchInput): Promise<string> {
  const payload = JSON.stringify([input.q.toLocaleLowerCase('en'), input.parish, input.archive, input.century, input.sort, input.limit]);
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(payload));
  return base64Url(new Uint8Array(digest)).slice(0, 24);
}
