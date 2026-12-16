const APPROVED_OPERATIONS = new Set([
  "checks.typecheck",
  "checks.lint",
  "checks.network",
  "checks.architecture",
  "checks.cycles",
  "tests.language",
]);
const APPROVED_BRANCHES = new Set(["main"]);

export function parseRunnerRequest(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== "branch" || keys[1] !== "operation") return null;
  if (typeof value.operation !== "string" || !APPROVED_OPERATIONS.has(value.operation)) return null;
  if (typeof value.branch !== "string" || !APPROVED_BRANCHES.has(value.branch)) return null;
  return { operation: value.operation, branch: value.branch };
}

/**
 * Best-effort guard for a single warm serverless instance. It reduces accidental
 * parallel sandbox creation and bursts on that instance, but is not a
 * deployment-wide or durable rate limiter.
 */
export function createExecutionLimiter({
  maxRuns = 4,
  windowMs = 60_000,
  now = () => Date.now(),
} = {}) {
  let starts = [];
  let inFlight = false;

  return {
    acquire() {
      const current = now();
      starts = starts.filter((startedAt) => current - startedAt < windowMs);

      if (inFlight) return { allowed: false, reason: "busy" };
      if (starts.length >= maxRuns) {
        return {
          allowed: false,
          reason: "rate_limited",
          retryAfterMs: Math.max(1, windowMs - (current - starts[0])),
        };
      }

      starts.push(current);
      inFlight = true;
      let released = false;
      return {
        allowed: true,
        release() {
          if (released) return;
          released = true;
          inFlight = false;
        },
      };
    },
  };
}
