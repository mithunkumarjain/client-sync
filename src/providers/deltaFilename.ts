import type { IDeltaLog } from './types.js';

export function generateDeltaFilename(delta: IDeltaLog): string {
  const parts = delta.id.split('_');
  if (parts.length >= 3 && parts[0] === 'delta') {
    const ts = parts[1];
    const rand = parts.slice(2).join('_');
    return `delta_${ts}_${rand}.json`;
  }
  const ts = Date.parse(delta.timestamp) || Date.now();
  const safeId = delta.id.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `delta_${ts}_${safeId}.json`;
}

export function parseDeltaTimestampFromFilename(filename: string): number | null {
  const match = filename.match(/^delta_(\d+)/);
  if (match && match[1]) {
    const ts = Number(match[1]);
    if (!isNaN(ts)) return ts;
  }
  return null;
}
