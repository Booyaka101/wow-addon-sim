// Zero-dependency 1-minimal delta-debugging (ddmin) shrinker (Zeller & Hildebrandt 2002).
//
// Given an array of items and a deterministic predicate `testFn(subset)` returning true
// when the target failure still reproduces, returns a 1-minimal subset that preserves
// the failure alongside evaluation counts.

/**
 * Shrink `items` to a 1-minimal failing subset.
 *
 * @template T
 * @param {T[]} items
 * @param {(subset: T[]) => boolean} testFn
 * @param {{ keyOf?: (item: T) => string }} [options]
 * @returns {{ minimal: T[], evaluations: number, verified: boolean }}
 */
export function ddmin(items, testFn, options = {}) {
  const keyOf = options.keyOf ?? ((item, idx) => (typeof item === 'string' ? item : `${idx}:${JSON.stringify(item)}`));
  const cache = new Map();
  let evaluations = 0;

  // Assign each original item a stable key so subset memoization is exact even for object items.
  const indexed = items.map((item, idx) => ({ item, key: keyOf(item, idx) }));

  function check(entries) {
    const cacheKey = entries.map((e) => e.key).join('\u0001');
    if (cache.has(cacheKey)) return cache.get(cacheKey);
    evaluations += 1;
    const result = Boolean(testFn(entries.map((e) => e.item)));
    cache.set(cacheKey, result);
    return result;
  }

  if (indexed.length === 0) {
    return { minimal: [], evaluations: 0, verified: false };
  }
  if (!check(indexed)) {
    return { minimal: [...items], evaluations, verified: false };
  }
  if (check([])) {
    return { minimal: [], evaluations, verified: true };
  }

  let current = indexed;
  let n = 2;

  while (current.length >= 2) {
    const chunkSize = Math.ceil(current.length / n);
    let reduced = false;

    // 1. Try complements first (removing one chunk at a time).
    for (let start = 0; start < current.length; start += chunkSize) {
      const end = Math.min(start + chunkSize, current.length);
      const complement = [...current.slice(0, start), ...current.slice(end)];
      if (complement.length === 0) continue;
      if (check(complement)) {
        current = complement;
        n = Math.max(n - 1, 2);
        reduced = true;
        break;
      }
    }
    if (reduced) continue;

    // 2. Try single chunks when n > 2 (for n == 2, chunks are identical to complements).
    if (n > 2) {
      for (let start = 0; start < current.length; start += chunkSize) {
        const end = Math.min(start + chunkSize, current.length);
        const chunk = current.slice(start, end);
        if (chunk.length === 0 || chunk.length === current.length) continue;
        if (check(chunk)) {
          current = chunk;
          n = 2;
          reduced = true;
          break;
        }
      }
      if (reduced) continue;
    }

    if (n >= current.length) break;
    n = Math.min(n * 2, current.length);
  }

  return {
    minimal: current.map((e) => e.item),
    evaluations,
    verified: true,
  };
}
