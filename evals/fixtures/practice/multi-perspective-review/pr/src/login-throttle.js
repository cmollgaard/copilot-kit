export const DEFAULTS = Object.freeze({
  maxFailures: 10,
  windowSeconds: 900,
  maxTrackedClients: 50_000,
});

function positiveInteger(name, value) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new TypeError(`loginThrottle.${name} must be a positive integer, got ${JSON.stringify(value)}`);
  }
  return value;
}

export function resolveOptions(options = {}) {
  const merged = { ...DEFAULTS, ...options };
  return {
    maxFailures: positiveInteger("maxFailures", merged.maxFailures),
    windowSeconds: positiveInteger("windowSeconds", merged.windowSeconds),
    maxTrackedClients: positiveInteger("maxTrackedClients", merged.maxTrackedClients),
  };
}

// Sliding-window count of failed logins per key. See docs/design/login-throttling.md.
export function createLoginThrottle({ store, now = Date.now, ...options }) {
  const { maxFailures, windowSeconds, maxTrackedClients } = resolveOptions(options);
  const windowMs = windowSeconds * 1000;

  function recent(key) {
    const cutoff = now() - windowMs;
    return (store.get(key) ?? []).filter((t) => t > cutoff);
  }

  return {
    check(key) {
      const failures = recent(key);
      if (failures.length < maxFailures) {
        return { allowed: true, remaining: maxFailures - failures.length };
      }
      const oldestCounted = failures[failures.length - maxFailures];
      return { allowed: false, retryAfterSeconds: Math.ceil((oldestCounted + windowMs - now()) / 1000) };
    },

    recordFailure(key) {
      const failures = [...recent(key), now()].slice(-maxFailures);
      if (!store.has(key) && store.size() >= maxTrackedClients) {
        store.delete(store.oldestKey());
      }
      store.set(key, failures);
    },
  };
}
