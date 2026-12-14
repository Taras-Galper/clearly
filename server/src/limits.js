/**
 * Small in-memory rate limiter: at most `max` hits per key in `windowMs`.
 * Old entries are swept regularly, so the map cannot grow without bound.
 * In memory is enough for one Node process (Hostinger runs one).
 */
export function limiter(windowMs, max) {
  const hits = new Map(); // key -> { n, since }
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (now - v.since > windowMs) hits.delete(k);
  }, Math.min(windowMs, 10 * 60_000));
  sweep.unref();
  /** Count a hit; true when the key is over its limit. */
  const hit = (key) => {
    const now = Date.now();
    let a = hits.get(key);
    if (!a || now - a.since > windowMs) {
      a = { n: 0, since: now };
      hits.set(key, a);
    }
    a.n++;
    return a.n > max;
  };
  hit.reset = (key) => hits.delete(key);
  return hit;
}
