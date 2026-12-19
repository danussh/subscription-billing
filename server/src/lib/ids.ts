import { randomUUID } from 'node:crypto';

/** Prefixed opaque IDs (sub_…, in_…) make logs and API payloads self-describing. */
export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
}
