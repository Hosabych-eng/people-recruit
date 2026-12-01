/**
 * Delete all stress-test candidates (emails ending with @stress.test)
 * and related rows left behind by SetNull relations.
 *
 * Usage (local DB only):
 *   npx tsx scripts/cleanup-stress.ts
 *
 * NEVER run against production.
 */

import { config as loadEnv } from "dotenv";
import { PrismaClient } from "@prisma/client";
import {
  STRESS_EMAIL_SUFFIX,
  STRESS_NAME_PREFIX,
  assertSafeDatabaseTarget,
} from "./stress-safety";

loadEnv();

const prisma = new PrismaClient();
const BATCH_SIZE = 1000;

async function deleteInBatches(
  ids: string[],
  label: string,
  deleter: (batch: string[]) => Promise<number>,
): Promise<number> {
  let total = 0;
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const batch = ids.slice(i, i + BATCH_SIZE);
    total += await deleter(batch);
    console.log(`  ${label}: ${Math.min(i + BATCH_SIZE, ids.length)}/${ids.length}`);
  }
  return total;
}

async function main() {
  assertSafeDatabaseTarget(process.env.DATABASE_URL);

  console.log(`Looking up candidates with email *${STRESS_EMAIL_SUFFIX}…`);

  const stressCandidates = await prisma.candidate.findMany({
    where: { email: { endsWith: STRESS_EMAIL_SUFFIX } },
    select: { id: true },
  });
  const ids = stressCandidates.map((c) => c.id);
  console.log(`Found ${ids.length} stress candidate(s).`);

  if (ids.length === 0) {
    // Still scrub orphan workforce events from previous partial cleanups.
    const orphanEvents = await prisma.workforceEvent.deleteMany({
      where: { personName: { startsWith: STRESS_NAME_PREFIX } },
    });
    console.log(
      `No stress candidates. Removed ${orphanEvents.count} orphan workforce event(s).`,
    );
    return;
  }

  const started = Date.now();

  // Explicit child deletes keep cleanup predictable even if FK rules change.
  // Most relations cascade from Candidate; WorkforceEvent uses SetNull.
  await deleteInBatches(ids, "emailMessages", async (batch) => {
    const r = await prisma.emailMessage.deleteMany({
      where: { candidateId: { in: batch } },
    });
    return r.count;
  });

  await deleteInBatches(ids, "interviews", async (batch) => {
    const r = await prisma.interview.deleteMany({
      where: { candidateId: { in: batch } },
    });
    return r.count;
  });

  await deleteInBatches(ids, "candidateNotes", async (batch) => {
    const r = await prisma.candidateNote.deleteMany({
      where: { candidateId: { in: batch } },
    });
    return r.count;
  });

  await deleteInBatches(ids, "applications", async (batch) => {
    const r = await prisma.candidateApplication.deleteMany({
      where: { candidateId: { in: batch } },
    });
    return r.count;
  });

  await deleteInBatches(ids, "tagAssignments", async (batch) => {
    const r = await prisma.candidateTagAssignment.deleteMany({
      where: { candidateId: { in: batch } },
    });
    return r.count;
  });

  await deleteInBatches(ids, "documents", async (batch) => {
    const r = await prisma.candidateDocument.deleteMany({
      where: { candidateId: { in: batch } },
    });
    return r.count;
  });

  await deleteInBatches(ids, "customFieldValues", async (batch) => {
    const r = await prisma.candidateCustomFieldValue.deleteMany({
      where: { candidateId: { in: batch } },
    });
    return r.count;
  });

  await deleteInBatches(ids, "evaluationScores", async (batch) => {
    const r = await prisma.candidateEvaluationScore.deleteMany({
      where: { candidateId: { in: batch } },
    });
    return r.count;
  });

  await deleteInBatches(ids, "links", async (batch) => {
    const r = await prisma.candidateLink.deleteMany({
      where: { candidateId: { in: batch } },
    });
    return r.count;
  });

  await deleteInBatches(ids, "testAssignments", async (batch) => {
    const r = await prisma.candidateTestAssignment.deleteMany({
      where: { candidateId: { in: batch } },
    });
    return r.count;
  });

  await deleteInBatches(ids, "workforceEvents", async (batch) => {
    const r = await prisma.workforceEvent.deleteMany({
      where: { candidateId: { in: batch } },
    });
    return r.count;
  });

  const orphanEvents = await prisma.workforceEvent.deleteMany({
    where: { personName: { startsWith: STRESS_NAME_PREFIX } },
  });
  console.log(`  orphan workforceEvents by name: ${orphanEvents.count}`);

  const deleted = await deleteInBatches(ids, "candidates", async (batch) => {
    const r = await prisma.candidate.deleteMany({
      where: { id: { in: batch } },
    });
    return r.count;
  });

  const remaining = await prisma.candidate.count({
    where: { email: { endsWith: STRESS_EMAIL_SUFFIX } },
  });

  const sec = ((Date.now() - started) / 1000).toFixed(2);
  console.log(
    `Cleanup done in ${sec}s. Deleted candidates: ${deleted}. Remaining stress rows: ${remaining}.`,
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
