/**
 * Where each failed send sits in the feed: after the last stored item at or before the moment it was sent
 * ('' = above everything). Sending ones stay at the bottom; a Retry re-stamps the time, so it moves down then.
 */
export function failedAnchors<T extends { at: number }>(failed: T[], items: { id: string; ts: number | null }[]) {
  const out = new Map<string, T[]>();
  for (const p of failed) {
    let anchor = '';
    for (const it of items) if (it.ts !== null && it.ts <= p.at) anchor = it.id;
    out.set(anchor, [...(out.get(anchor) ?? []), p]);
  }
  return out;
}
