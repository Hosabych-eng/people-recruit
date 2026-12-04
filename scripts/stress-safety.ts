/**
 * Shared safety guards for stress-test scripts.
 * Refuse production / known hosted DB URLs unless explicitly forced.
 */

const PROD_HOST_MARKERS = [
  "supabase.co",
  "vercel.app",
  "neon.tech",
  "amazonaws.com",
  "people-recruit.vercel.app",
];

const LOCAL_HOST_MARKERS = [
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "host.docker.internal",
];

export const STRESS_EMAIL_DOMAIN = "stress.test";
export const STRESS_EMAIL_SUFFIX = `@${STRESS_EMAIL_DOMAIN}`;
export const STRESS_NAME_PREFIX = "Stress Candidate";

export function assertSafeDatabaseTarget(databaseUrl: string | undefined): void {
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL is missing. Point it at a local/staging Postgres only.",
    );
  }

  const force = process.env.STRESS_ALLOW_REMOTE === "1";
  const lower = databaseUrl.toLowerCase();
  const looksLocal = LOCAL_HOST_MARKERS.some((h) => lower.includes(h));
  const looksProd = PROD_HOST_MARKERS.some((h) => lower.includes(h));

  if (looksProd && !force) {
    throw new Error(
      [
        "Refusing to run stress tooling against a production-like DATABASE_URL.",
        "Use local Docker Postgres (see docker-compose.yml).",
        "Override only for a dedicated staging DB: STRESS_ALLOW_REMOTE=1",
      ].join(" "),
    );
  }

  if (!looksLocal && !force) {
    throw new Error(
      [
        "DATABASE_URL does not look local (localhost / 127.0.0.1).",
        "Stress scripts must not hit production.",
        "Use a local/staging DB, or set STRESS_ALLOW_REMOTE=1 for intentional staging.",
      ].join(" "),
    );
  }
}

export function assertSafeLoadTestBaseUrl(baseUrl: string): void {
  const force = process.env.STRESS_ALLOW_REMOTE === "1";
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error(`Invalid LOAD_TEST_BASE_URL / NEXTAUTH_URL: ${baseUrl}`);
  }

  const host = url.hostname.toLowerCase();
  const looksLocal =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    host.endsWith(".local");

  if (!looksLocal && !force) {
    throw new Error(
      [
        `Refusing load test against non-local host: ${host}`,
        "Run against local `npm run dev` only.",
        "Override for staging: STRESS_ALLOW_REMOTE=1",
      ].join(" "),
    );
  }
}

export function parseCountArg(
  argv: string[],
  defaultCount: number,
): number {
  const raw = argv.find((a) => a.startsWith("--count="));
  if (!raw) return defaultCount;
  const n = Number.parseInt(raw.slice("--count=".length), 10);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`Invalid --count value: ${raw}`);
  }
  return n;
}

export function parseFlag(argv: string[], name: string, fallback: number): number {
  const raw = argv.find((a) => a.startsWith(`${name}=`));
  if (!raw) return fallback;
  const n = Number.parseInt(raw.slice(name.length + 1), 10);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`Invalid ${name} value: ${raw}`);
  }
  return n;
}
