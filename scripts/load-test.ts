/**
 * Lightweight concurrent load test against local Next.js API routes.
 *
 * Usage (local server only):
 *   # Put a valid session cookie in .env first, then:
 *   npx tsx scripts/load-test.ts
 *   npx tsx scripts/load-test.ts --connections=30 --duration=30
 *
 * Env:
 *   LOAD_TEST_BASE_URL          default http://localhost:3000
 *   LOAD_TEST_SESSION_COOKIE    full Cookie header value, OR
 *   NEXTAUTH_SESSION_TOKEN      raw token → sent as next-auth.session-token
 *   __Secure-next-auth.session-token  also accepted as env key via .env parse
 *
 * NEVER point at production.
 */

import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  assertSafeLoadTestBaseUrl,
  parseFlag,
} from "./stress-safety";

type Sample = {
  path: string;
  status: number;
  ms: number;
  ok: boolean;
};

const ENDPOINTS = [
  "/api/candidates",
  "/api/vacancies",
  "/api/jobs",
  "/api/stages",
  "/api/recruiters",
  "/api/analytics",
] as const;

function loadDotEnvFile(): Record<string, string> {
  const envPath = resolve(process.cwd(), ".env");
  const out: Record<string, string> = {};
  if (!existsSync(envPath)) return out;
  const text = readFileSync(envPath, "utf8");
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function resolveSessionCookie(fileEnv: Record<string, string>): string {
  const fromFull =
    process.env.LOAD_TEST_SESSION_COOKIE ||
    fileEnv.LOAD_TEST_SESSION_COOKIE;
  if (fromFull?.trim()) return fromFull.trim();

  const secure =
    process.env["__Secure-next-auth.session-token"] ||
    fileEnv["__Secure-next-auth.session-token"];
  const plain =
    process.env["next-auth.session-token"] ||
    fileEnv["next-auth.session-token"] ||
    process.env.NEXTAUTH_SESSION_TOKEN ||
    fileEnv.NEXTAUTH_SESSION_TOKEN;

  if (secure?.trim()) {
    return `__Secure-next-auth.session-token=${secure.trim()}`;
  }
  if (plain?.trim()) {
    return `next-auth.session-token=${plain.trim()}`;
  }

  throw new Error(
    [
      "Missing session cookie for authenticated load test.",
      "Set LOAD_TEST_SESSION_COOKIE, or NEXTAUTH_SESSION_TOKEN,",
      "or `next-auth.session-token` / `__Secure-next-auth.session-token` in .env",
    ].join(" "),
  );
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx];
}

async function worker(
  baseUrl: string,
  cookie: string,
  stopAt: number,
  samples: Sample[],
): Promise<void> {
  let i = 0;
  while (Date.now() < stopAt) {
    const path = ENDPOINTS[i % ENDPOINTS.length];
    i += 1;
    const started = Date.now();
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        headers: {
          Cookie: cookie,
          Accept: "application/json",
        },
      });
      // Drain body so sockets can reuse.
      await res.arrayBuffer();
      samples.push({
        path,
        status: res.status,
        ms: Date.now() - started,
        ok: res.ok,
      });
    } catch {
      samples.push({
        path,
        status: 0,
        ms: Date.now() - started,
        ok: false,
      });
    }
  }
}

async function main() {
  const fileEnv = loadDotEnvFile();
  const argv = process.argv.slice(2);
  const connections = parseFlag(argv, "--connections", 30);
  const durationSec = parseFlag(argv, "--duration", 30);

  if (connections < 20 || connections > 50) {
    console.warn(
      `Note: recommended concurrency is 20–50 (got ${connections}).`,
    );
  }

  const baseUrl = (
    process.env.LOAD_TEST_BASE_URL ||
    fileEnv.LOAD_TEST_BASE_URL ||
    process.env.NEXTAUTH_URL ||
    fileEnv.NEXTAUTH_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    fileEnv.NEXT_PUBLIC_APP_URL ||
    "http://localhost:3000"
  ).replace(/\/$/, "");

  assertSafeLoadTestBaseUrl(baseUrl);
  const cookie = resolveSessionCookie(fileEnv);

  console.log(`Load test → ${baseUrl}`);
  console.log(
    `Connections: ${connections}, duration: ${durationSec}s, endpoints: ${ENDPOINTS.join(", ")}`,
  );

  const samples: Sample[] = [];
  const stopAt = Date.now() + durationSec * 1000;
  const workers = Array.from({ length: connections }, () =>
    worker(baseUrl, cookie, stopAt, samples),
  );

  const wallStart = Date.now();
  await Promise.all(workers);
  const wallMs = Date.now() - wallStart;

  const latencies = samples.map((s) => s.ms).sort((a, b) => a - b);
  const avg =
    latencies.length === 0
      ? 0
      : latencies.reduce((a, b) => a + b, 0) / latencies.length;
  const rps = samples.length / (wallMs / 1000);

  let status4xx = 0;
  let status5xx = 0;
  let status0 = 0;
  const byPath = new Map<string, number>();

  for (const s of samples) {
    byPath.set(s.path, (byPath.get(s.path) ?? 0) + 1);
    if (s.status === 0) status0 += 1;
    else if (s.status >= 400 && s.status < 500) status4xx += 1;
    else if (s.status >= 500) status5xx += 1;
  }

  console.log("\n=== Results ===");
  console.log(`Requests:     ${samples.length}`);
  console.log(`Wall time:    ${(wallMs / 1000).toFixed(2)}s`);
  console.log(`RPS:          ${rps.toFixed(2)}`);
  console.log(`Avg latency:  ${avg.toFixed(1)} ms`);
  console.log(`p95 latency:  ${percentile(latencies, 95).toFixed(1)} ms`);
  console.log(`p99 latency:  ${percentile(latencies, 99).toFixed(1)} ms`);
  console.log(`4xx errors:   ${status4xx}`);
  console.log(`5xx errors:   ${status5xx}`);
  console.log(`Network fail: ${status0}`);
  console.log("Per endpoint:");
  for (const path of ENDPOINTS) {
    console.log(`  ${path}: ${byPath.get(path) ?? 0}`);
  }

  if (status4xx + status5xx + status0 > 0) {
    process.exitCode = 2;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
