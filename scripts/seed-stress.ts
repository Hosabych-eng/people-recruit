/**
 * Seed fake candidates for local/staging stress tests.
 *
 * Usage (local DB only):
 *   npx tsx scripts/seed-stress.ts
 *   npx tsx scripts/seed-stress.ts --count=5000
 *
 * Markers: email `stress_<n>@stress.test`, name `Stress Candidate <n>`
 * NEVER run against production.
 */

import { randomUUID } from "node:crypto";
import { config as loadEnv } from "dotenv";
import { PrismaClient, type Prisma } from "@prisma/client";
import {
  STRESS_EMAIL_SUFFIX,
  STRESS_NAME_PREFIX,
  assertSafeDatabaseTarget,
  parseCountArg,
} from "./stress-safety";

loadEnv();

const BATCH_SIZE = 500;
const DEFAULT_COUNT = 5000;

const prisma = new PrismaClient();

type Placement = {
  jobId: string;
  stageId: string;
};

type PreparedRow = {
  candidate: Prisma.CandidateCreateManyInput;
  application: Prisma.CandidateApplicationCreateManyInput;
};

async function loadPlacements(): Promise<Placement[]> {
  const jobs = await prisma.job.findMany({
    where: { stages: { some: {} } },
    select: {
      id: true,
      stages: {
        select: { id: true },
        orderBy: { orderInPipeline: "asc" },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  const placements: Placement[] = [];
  for (const job of jobs) {
    for (const stage of job.stages) {
      placements.push({ jobId: job.id, stageId: stage.id });
    }
  }
  return placements;
}

function buildBatch(
  startIndex: number,
  size: number,
  placements: Placement[],
  runId: string,
): PreparedRow[] {
  const rows: PreparedRow[] = [];
  for (let i = 0; i < size; i++) {
    const n = startIndex + i;
    const placement = placements[n % placements.length];
    const id = randomUUID();
    rows.push({
      candidate: {
        id,
        name: `${STRESS_NAME_PREFIX} ${n}`,
        email: `stress_${runId}_${n}${STRESS_EMAIL_SUFFIX}`,
        phone: `+1000${String(n).padStart(7, "0")}`,
        position: `Stress Role ${n % 17}`,
        location: n % 2 === 0 ? "Remote" : "Kyiv",
        skills: ["stress-test", "load"],
        isNew: true,
        jobId: placement.jobId,
        stageId: placement.stageId,
      },
      application: {
        candidateId: id,
        jobId: placement.jobId,
        stageId: placement.stageId,
      },
    });
  }
  return rows;
}

async function main() {
  assertSafeDatabaseTarget(process.env.DATABASE_URL);

  const count = parseCountArg(process.argv.slice(2), DEFAULT_COUNT);
  console.log(`Stress seed: inserting ${count} candidates (batch=${BATCH_SIZE})…`);

  const placements = await loadPlacements();
  if (placements.length === 0) {
    throw new Error(
      "No jobs/stages found. Run `npm run db:seed` first so vacancies exist.",
    );
  }

  console.log(
    `Using ${placements.length} stage placement(s) across existing vacancies.`,
  );

  const runId = Date.now().toString(36);
  let inserted = 0;
  let appsInserted = 0;
  const started = Date.now();

  while (inserted < count) {
    const size = Math.min(BATCH_SIZE, count - inserted);
    const prepared = buildBatch(inserted + 1, size, placements, runId);
    const candResult = await prisma.candidate.createMany({
      data: prepared.map((r) => r.candidate),
    });
    const appResult = await prisma.candidateApplication.createMany({
      data: prepared.map((r) => r.application),
      skipDuplicates: true,
    });
    inserted += candResult.count;
    appsInserted += appResult.count;
    const elapsed = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`  … ${inserted}/${count} (${elapsed}s)`);
  }

  const totalSec = ((Date.now() - started) / 1000).toFixed(2);
  console.log(
    `Done. Candidates: ${inserted}, applications: ${appsInserted}, time: ${totalSec}s`,
  );
  console.log(
    `Marker: emails end with ${STRESS_EMAIL_SUFFIX}. Cleanup: npx tsx scripts/cleanup-stress.ts`,
  );
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
