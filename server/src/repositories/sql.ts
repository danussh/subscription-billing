/** Small helpers for building UPDATE statements from camelCase patches. */
export function toSnake(key: string): string {
  return key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

export function toDbValue(value: unknown): unknown {
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

export function buildSet(patch: Record<string, unknown>): { clause: string; values: unknown[] } {
  const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
  return {
    clause: entries.map(([k]) => `${toSnake(k)} = ?`).join(', '),
    values: entries.map(([, v]) => toDbValue(v)),
  };
}
