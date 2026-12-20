const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

function fnv1a32(text: string): number {
  let hash = FNV_OFFSET;
  for (const byte of Buffer.from(text, 'utf8')) {
    hash ^= byte;
    hash = Math.imul(hash, FNV_PRIME);
  }
  return hash >>> 0;
}

/** Deterministic per-workspace port in [47000, 48000). Case- and slash-insensitive. */
export function portForWorkspace(folderPath: string): number {
  return 47000 + (fnv1a32(folderPath.toLowerCase().replace(/\\/g, '/')) % 1000);
}
