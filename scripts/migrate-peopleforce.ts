/**
 * Autonomous PeopleForce → PeopleRecruit migration.
 *
 * Does NOT run against live data unless you invoke it with a real
 * PEOPLEFORCE_API_KEY (+ DATABASE_URL for non-dry runs). Safe to land and dry-run.
 *
 * Usage:
 *   PEOPLEFORCE_API_KEY=… npx tsx scripts/migrate-peopleforce.ts --dry-run --limit=5
 *   npx tsx --env-file=.env scripts/migrate-peopleforce.ts --dry-run --limit=10
 *   npx tsx --env-file=.env scripts/migrate-peopleforce.ts
 *
 * See scripts/README-migration.md
 */

import { writeFileSync } from "fs";
import { resolve } from "path";
import type { ApplicationSource, PrismaClient } from "@prisma/client";
import {
  PeopleForceClient,
  type PeopleForceCandidate,
  type PeopleForceCandidateApplication,
  type PeopleForcePipeline,
  type PeopleForceResumeObject,
  type PeopleForceVacancy,
} from "../src/lib/peopleforce/client";

const PAGE_DELAY_MS = 250;
const ERRORS_FILE = resolve(process.cwd(), "migration-errors.json");

type CliOptions = {
  dryRun: boolean;
  limit: number | null;
};

type MigrationError = {
  at: string;
  peopleforceCandidateId?: number;
  message: string;
};

type MigrationStats = {
  vacanciesFetched: number;
  jobsCreated: number;
  jobsMatched: number;
  candidatesFetched: number;
  candidatesCreated: number;
  candidatesUpdated: number;
  candidatesSkipped: number;
  resumesResolved: number;
  resumesUploaded: number;
  errors: MigrationError[];
};

function parseArgs(argv: string[]): CliOptions {
  let dryRun = false;
  let limit: number | null = null;

  for (const arg of argv) {
    if (arg === "--dry-run") dryRun = true;
    const limitMatch = arg.match(/^--limit=(\d+)$/);
    if (limitMatch) limit = Number(limitMatch[1]);
  }

  return { dryRun, limit };
}

function loadDotEnvIfPresent() {
  // Prefer `npx tsx --env-file=.env …` or inline env. Fallback for plain `tsx`.
  if (process.env.PEOPLEFORCE_API_KEY || process.env.DATABASE_URL) return;

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require("fs") as typeof import("fs");
    const envPath = resolve(process.cwd(), ".env");
    if (!fs.existsSync(envPath)) return;

    for (const raw of fs.readFileSync(envPath, "utf8").split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let value = line.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = value;
    }
  } catch {
    // ignore — env may already be injected
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizePhone(
  phoneNumbers?: { number?: string }[] | string[] | null,
): string | null {
  if (!phoneNumbers?.length) return null;
  const first = phoneNumbers[0];
  if (typeof first === "string") return first.trim() || null;
  return first?.number?.trim() || null;
}

function normalizeName(name: string) {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/** PeopleForce list payload: `resume: true`. Detail may still nest an object. */
function hasResumeFlag(candidate: PeopleForceCandidate): boolean {
  if (candidate.resume === true) return true;
  if (candidate.resume && typeof candidate.resume === "object") {
    return Boolean(candidate.resume.url?.trim());
  }
  return Boolean(candidate.resume_url?.trim());
}

function nestedResume(
  candidate: PeopleForceCandidate,
): PeopleForceResumeObject | null {
  return candidate.resume && typeof candidate.resume === "object"
    ? candidate.resume
    : null;
}

function resolveResumeUrl(candidate: PeopleForceCandidate): string | null {
  const flat = candidate.resume_url?.trim();
  if (flat) return flat;
  return nestedResume(candidate)?.url?.trim() || null;
}

function resolveResumeFileName(
  candidate: PeopleForceCandidate,
  resumeUrl: string | null,
): string {
  const nested = nestedResume(candidate)?.file_name?.trim();
  if (nested) return nested;

  if (resumeUrl) {
    try {
      const pathname = new URL(resumeUrl).pathname;
      const leaf = decodeURIComponent(pathname.split("/").pop() || "").trim();
      if (leaf) return leaf;
    } catch {
      // ignore malformed URL
    }
  }

  return `peopleforce-resume-${candidate.id}.pdf`;
}

/** Strip `<br>` / `<br/>` / `<br />` into newlines; collapse excess blank lines. */
function cleanCoverLetter(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleaned || null;
}

function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function isLinkedInUrl(value: string): boolean {
  try {
    const host = new URL(value.trim()).hostname.toLowerCase();
    return host === "linkedin.com" || host.endsWith(".linkedin.com");
  } catch {
    return false;
  }
}

/** Drop broken/non-http entries; pull LinkedIn aside. */
function splitUrls(urls: string[] | null | undefined): {
  linkedInUrl: string | null;
  otherUrls: string[];
} {
  const valid = (urls ?? []).map((u) => String(u).trim()).filter(isValidHttpUrl);
  const linkedInUrl = valid.find(isLinkedInUrl) ?? null;
  const otherUrls = valid.filter((u) => u !== linkedInUrl);
  return { linkedInUrl, otherUrls };
}

function primaryApplication(
  candidate: PeopleForceCandidate,
): PeopleForceCandidateApplication | undefined {
  const apps = candidate.applications ?? [];
  return apps.find((app) => !app.disqualified_at) ?? apps[0];
}

function resolveVacancyTitle(
  candidate: PeopleForceCandidate,
  vacanciesById: Map<number, PeopleForceVacancy>,
): string {
  const app = primaryApplication(candidate);
  const fromApp = app?.vacancy?.title?.trim();
  if (fromApp) return fromApp;

  const fromNested =
    candidate.vacancy?.title?.trim() || candidate.job?.title?.trim();
  if (fromNested) return fromNested;

  const vacancyId =
    app?.vacancy?.id ??
    candidate.vacancy_id ??
    candidate.vacancy?.id ??
    candidate.job?.id;
  if (vacancyId != null) {
    const vacancy = vacanciesById.get(Number(vacancyId));
    if (vacancy?.title) return vacancy.title;
  }

  return "PeopleForce import";
}

function resolvePipelineStageName(candidate: PeopleForceCandidate): string | null {
  return primaryApplication(candidate)?.pipeline_state?.name?.trim() || null;
}

async function ensureJob(
  prisma: PrismaClient,
  title: string,
  vacancy: PeopleForceVacancy | undefined,
  pipeline: PeopleForcePipeline | undefined,
  dryRun: boolean,
  stats: MigrationStats,
) {
  const existing = await prisma.job.findFirst({
    where: { title },
    include: { stages: { orderBy: { orderInPipeline: "asc" } } },
  });

  if (existing) {
    stats.jobsMatched += 1;
    return existing;
  }

  stats.jobsCreated += 1;
  if (dryRun) {
    return null;
  }

  const stageNames =
    pipeline?.stages
      ?.slice()
      .sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0))
      .map((stage) => stage.name) ?? [
      "New candidate",
      "Screening",
      "Interview",
      "Offered",
      "Hired",
      "Rejected",
    ];

  return prisma.job.create({
    data: {
      title,
      description: vacancy?.description?.trim() || title,
      status: vacancy?.state === "opened" ? "OPEN" : "DRAFT",
      openedAt: vacancy?.state === "opened" ? new Date() : undefined,
      stages: {
        create: stageNames.map((name, index) => ({
          name,
          orderInPipeline: index,
        })),
      },
    },
    include: { stages: { orderBy: { orderInPipeline: "asc" } } },
  });
}

async function findExistingCandidate(
  prisma: PrismaClient,
  email: string | null | undefined,
  name: string,
) {
  if (email?.trim()) {
    const byEmail = await prisma.candidate.findFirst({
      where: { email: { equals: email.trim(), mode: "insensitive" } },
      include: {
        documents: { where: { category: "RESUME" }, take: 1 },
        stage: true,
        links: true,
      },
    });
    if (byEmail) return byEmail;
  }

  return prisma.candidate.findFirst({
    where: { name: { equals: name.trim(), mode: "insensitive" } },
    include: {
      documents: { where: { category: "RESUME" }, take: 1 },
      stage: true,
      links: true,
    },
  });
}

async function uploadResume(input: {
  apiKey: string;
  resumeUrl: string;
  fileName: string;
  mimeType?: string | null;
  candidateId: string;
  dryRun: boolean;
}): Promise<{
  filePath: string;
  publicUrl: string | null;
  fileName: string;
  mimeType: string;
  fileSize: number;
} | null> {
  if (input.dryRun) {
    return {
      filePath: `dry-run/${input.candidateId}/${input.fileName}`,
      publicUrl: null,
      fileName: input.fileName,
      mimeType: input.mimeType ?? "application/pdf",
      fileSize: 0,
    };
  }

  const { saveRemoteFileToStorage } = await import("../src/lib/file-storage");
  const {
    getCandidateDocumentsBucket,
    getSupabasePublicUrl,
    isSupabaseStorageEnabled,
  } = await import("../src/lib/supabase-storage");

  const saved = await saveRemoteFileToStorage("candidate-documents", {
    url: input.resumeUrl,
    fileName: input.fileName,
    mimeType: input.mimeType ?? "application/pdf",
    headers: {
      Accept: "application/json",
      "User-Agent": "Mozilla/5.0",
      "X-API-KEY": input.apiKey,
    },
    candidateId: input.candidateId,
  });

  const publicUrl = isSupabaseStorageEnabled()
    ? getSupabasePublicUrl(getCandidateDocumentsBucket(), saved.filePath)
    : null;

  return {
    filePath: saved.filePath,
    publicUrl,
    fileName: saved.fileName,
    mimeType: saved.mimeType,
    fileSize: saved.fileSize,
  };
}

async function upsertCandidateLinks(
  prisma: PrismaClient,
  candidateId: string,
  linkedInUrl: string | null,
  otherUrls: string[],
) {
  const desired: { label: string; url: string }[] = [];
  if (linkedInUrl) desired.push({ label: "LinkedIn", url: linkedInUrl });
  for (const url of otherUrls) {
    desired.push({ label: "Link", url });
  }

  for (const link of desired) {
    const existing = await prisma.candidateLink.findFirst({
      where: { candidateId, url: link.url },
      select: { id: true },
    });
    if (existing) continue;
    await prisma.candidateLink.create({
      data: { candidateId, label: link.label, url: link.url },
    });
  }
}

/**
 * Two-step CV resolve:
 * list has `resume: true` only → GET /candidates/{id} after 250ms → resume_url.
 */
async function resolveCandidateResumeUrl(
  client: PeopleForceClient,
  listItem: PeopleForceCandidate,
): Promise<{ details: PeopleForceCandidate; resumeUrl: string | null }> {
  let details: PeopleForceCandidate = listItem;
  let resumeUrl = resolveResumeUrl(listItem);

  if (hasResumeFlag(listItem) && !resumeUrl) {
    await sleep(PAGE_DELAY_MS);
    details = await client.getCandidate(listItem.id);
    resumeUrl = resolveResumeUrl(details);
  } else if (!resumeUrl) {
    // Still enrich details when useful fields are missing from the list row.
    try {
      await sleep(PAGE_DELAY_MS);
      details = await client.getCandidate(listItem.id);
      resumeUrl = resolveResumeUrl(details) ?? resumeUrl;
    } catch {
      // keep list payload
    }
  }

  return { details, resumeUrl };
}

async function migrateCandidate(input: {
  prisma: PrismaClient | null;
  client: PeopleForceClient;
  apiKey: string;
  listItem: PeopleForceCandidate;
  vacanciesById: Map<number, PeopleForceVacancy>;
  pipelines: PeopleForcePipeline[];
  dryRun: boolean;
  stats: MigrationStats;
  index: number;
  total: number;
}) {
  const { client, apiKey, listItem, dryRun, stats } = input;
  const label = `[${input.index + 1}/${input.total}] PF#${listItem.id}`;

  let details: PeopleForceCandidate;
  let resumeUrl: string | null;
  try {
    ({ details, resumeUrl } = await resolveCandidateResumeUrl(client, listItem));
  } catch (error) {
    stats.errors.push({
      at: new Date().toISOString(),
      peopleforceCandidateId: listItem.id,
      message: `getCandidate/resume resolve failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    });
    details = listItem;
    resumeUrl = resolveResumeUrl(listItem);
  }

  if (resumeUrl) stats.resumesResolved += 1;

  const name =
    details.full_name?.trim() ||
    listItem.full_name?.trim() ||
    `PeopleForce candidate ${listItem.id}`;
  const email = details.email?.trim() || listItem.email?.trim() || null;
  const phone = normalizePhone(details.phone_numbers ?? listItem.phone_numbers);
  const coverLetter = cleanCoverLetter(
    details.cover_letter ?? listItem.cover_letter,
  );
  const { linkedInUrl, otherUrls } = splitUrls(details.urls ?? listItem.urls);
  const jobTitle = resolveVacancyTitle(details, input.vacanciesById);
  const stageName = resolvePipelineStageName(details);
  const telegram =
    details.telegram_username?.trim()?.replace(/^@/, "") || null;

  console.log(
    `${label} ${name}${email ? ` <${email}>` : ""} → job «${jobTitle}»` +
      `${stageName ? ` [${stageName}]` : ""}` +
      `${resumeUrl ? " +CV" : hasResumeFlag(listItem) ? " (resume flag, no url)" : ""}` +
      `${linkedInUrl ? " +LI" : ""}`,
  );

  if (dryRun || !input.prisma) {
    console.log(
      `${label} dry-run: resume_url=${resumeUrl ?? "null"}` +
        `${linkedInUrl ? `; linkedin=${linkedInUrl}` : ""}` +
        `${otherUrls.length ? `; other_urls=${otherUrls.length}` : ""}` +
        `${coverLetter ? `; cover_letter_chars=${coverLetter.length}` : ""}`,
    );
    stats.candidatesCreated += 1;
    if (resumeUrl) stats.resumesUploaded += 1;
    return;
  }

  const prisma = input.prisma;
  const app = primaryApplication(details);
  const vacancyId =
    app?.vacancy?.id ??
    details.vacancy_id ??
    details.vacancy?.id ??
    details.job?.id ??
    listItem.vacancy_id;
  const vacancy =
    vacancyId != null ? input.vacanciesById.get(Number(vacancyId)) : undefined;
  const pipeline =
    vacancy?.pipeline_id != null
      ? input.pipelines.find((p) => String(p.id) === String(vacancy.pipeline_id))
      : input.pipelines[0];

  const job = await ensureJob(
    prisma,
    jobTitle,
    vacancy,
    pipeline,
    dryRun,
    stats,
  );

  if (!job) {
    stats.candidatesCreated += 1;
    if (resumeUrl) stats.resumesUploaded += 1;
    return;
  }

  const existing = await findExistingCandidate(prisma, email, name);

  if (existing) {
    if (!resumeUrl) {
      await upsertCandidateLinks(prisma, existing.id, linkedInUrl, otherUrls);
      console.log(`${label} skip (exists, no resume_url)`);
      stats.candidatesSkipped += 1;
      return;
    }

    const hasResumeDoc = existing.documents.length > 0;
    const hasDurableLink =
      Boolean(existing.resumeLink) &&
      !existing.resumeLink!.startsWith("peopleforce://");

    if (hasResumeDoc && hasDurableLink) {
      await upsertCandidateLinks(prisma, existing.id, linkedInUrl, otherUrls);
      console.log(`${label} skip (exists, resume already stored)`);
      stats.candidatesSkipped += 1;
      return;
    }

    try {
      const uploaded = await uploadResume({
        apiKey,
        resumeUrl,
        fileName: resolveResumeFileName(details, resumeUrl),
        mimeType: nestedResume(details)?.content_type,
        candidateId: existing.id,
        dryRun: false,
      });

      if (uploaded) {
        if (!hasResumeDoc) {
          await prisma.candidateDocument.create({
            data: {
              candidateId: existing.id,
              category: "RESUME",
              title: "Resume (PeopleForce)",
              fileName: uploaded.fileName,
              filePath: uploaded.filePath,
              mimeType: uploaded.mimeType,
              fileSize: uploaded.fileSize,
              uploadedByName: "PeopleForce Migration",
            },
          });
        }

        const durableUrl =
          uploaded.publicUrl ??
          existing.resumeLink ??
          `storage://${uploaded.filePath}`;

        await prisma.candidate.update({
          where: { id: existing.id },
          data: {
            resumeLink: durableUrl,
            phone: existing.phone ?? phone,
            email: existing.email ?? email,
            coverLetter: existing.coverLetter ?? coverLetter,
            telegram: existing.telegram ?? telegram,
            location: existing.location ?? details.location ?? null,
            position: existing.position ?? details.position ?? null,
          },
        });

        await upsertCandidateLinks(prisma, existing.id, linkedInUrl, otherUrls);

        stats.resumesUploaded += 1;
        stats.candidatesUpdated += 1;
        console.log(`${label} updated resume → ${durableUrl}`);
      }
    } catch (error) {
      stats.errors.push({
        at: new Date().toISOString(),
        peopleforceCandidateId: listItem.id,
        message: `Resume update failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    }
    return;
  }

  const preferredStageName = stageName;
  const stage =
    (preferredStageName
      ? job.stages.find(
          (s) => s.name.trim().toLowerCase() === preferredStageName.toLowerCase(),
        )
      : undefined) ?? job.stages[0];

  if (!stage) {
    stats.errors.push({
      at: new Date().toISOString(),
      peopleforceCandidateId: listItem.id,
      message: `Job ${job.id} has no stages`,
    });
    return;
  }

  const candidate = await prisma.candidate.create({
    data: {
      name,
      email,
      phone,
      resumeLink: resumeUrl ? `peopleforce://candidate/${listItem.id}` : null,
      coverLetter,
      expectedSalary: details.desired_salary ?? null,
      salaryCurrency:
        details.desired_salary_currency ?? details.currency_code ?? "USD",
      applicationSource: "MANUAL" as ApplicationSource,
      location: details.location ?? null,
      position: details.position ?? null,
      telegram,
      skills: details.skills ?? [],
      jobId: job.id,
      stageId: stage.id,
    },
  });

  const { syncCandidateApplication } = await import("../src/lib/settings/defaults");
  await syncCandidateApplication(candidate.id, job.id, stage.id);
  await upsertCandidateLinks(prisma, candidate.id, linkedInUrl, otherUrls);
  stats.candidatesCreated += 1;

  if (!resumeUrl) {
    console.log(`${label} created ${candidate.id} (no resume)`);
    return;
  }

  try {
    const uploaded = await uploadResume({
      apiKey,
      resumeUrl,
      fileName: resolveResumeFileName(details, resumeUrl),
      mimeType: nestedResume(details)?.content_type,
      candidateId: candidate.id,
      dryRun: false,
    });

    if (uploaded) {
      await prisma.candidateDocument.create({
        data: {
          candidateId: candidate.id,
          category: "RESUME",
          title: "Resume (PeopleForce)",
          fileName: uploaded.fileName,
          filePath: uploaded.filePath,
          mimeType: uploaded.mimeType,
          fileSize: uploaded.fileSize,
          uploadedByName: "PeopleForce Migration",
        },
      });

      const durableUrl = uploaded.publicUrl ?? `storage://${uploaded.filePath}`;

      await prisma.candidate.update({
        where: { id: candidate.id },
        data: { resumeLink: durableUrl },
      });

      stats.resumesUploaded += 1;
      console.log(`${label} created ${candidate.id} + resume → ${durableUrl}`);
    }
  } catch (error) {
    stats.errors.push({
      at: new Date().toISOString(),
      peopleforceCandidateId: listItem.id,
      message: `Resume upload failed for new candidate ${candidate.id}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    });
    console.log(`${label} created ${candidate.id} (resume failed)`);
  }
}

async function main() {
  loadDotEnvIfPresent();
  const options = parseArgs(process.argv.slice(2));

  const apiKey = process.env.PEOPLEFORCE_API_KEY?.trim();
  if (!apiKey) {
    console.error(
      "Missing PEOPLEFORCE_API_KEY. Pass it via env (never commit the key).",
    );
    console.error(
      "This script was not run against live data. Exiting without changes.",
    );
    process.exitCode = 1;
    return;
  }

  if (!options.dryRun && !process.env.DATABASE_URL) {
    console.error("Missing DATABASE_URL (required unless --dry-run).");
    process.exitCode = 1;
    return;
  }

  const prisma: PrismaClient | null = options.dryRun
    ? null
    : new (await import("@prisma/client")).PrismaClient();

  const client = new PeopleForceClient(apiKey);
  const stats: MigrationStats = {
    vacanciesFetched: 0,
    jobsCreated: 0,
    jobsMatched: 0,
    candidatesFetched: 0,
    candidatesCreated: 0,
    candidatesUpdated: 0,
    candidatesSkipped: 0,
    resumesResolved: 0,
    resumesUploaded: 0,
    errors: [],
  };

  console.log(
    `PeopleForce migration starting (dryRun=${options.dryRun}, limit=${options.limit ?? "∞"}, delay=${PAGE_DELAY_MS}ms)`,
  );

  try {
    let vacancies: PeopleForceVacancy[] = [];
    let pipelines: PeopleForcePipeline[] = [];

    if (!options.dryRun) {
      [vacancies, pipelines] = await Promise.all([
        client.listVacancies({ delayMs: PAGE_DELAY_MS }),
        client.listPipelines({ delayMs: PAGE_DELAY_MS }),
      ]);
      stats.vacanciesFetched = vacancies.length;
      console.log(
        `Fetched ${vacancies.length} vacancies, ${pipelines.length} pipelines`,
      );
    } else {
      console.log("Dry-run: skipping vacancy/pipeline fetch (no DB write).");
    }

    const vacanciesById = new Map(vacancies.map((v) => [v.id, v]));

    const candidates = await client.listCandidates({
      delayMs: PAGE_DELAY_MS,
      maxItems: options.limit ?? undefined,
    });
    stats.candidatesFetched = candidates.length;
    console.log(`Fetched ${candidates.length} candidates`);

    const seenKeys = new Set<string>();

    for (let index = 0; index < candidates.length; index += 1) {
      const item = candidates[index];
      const keyEmail = item.email?.trim().toLowerCase();
      const keyName = item.full_name ? normalizeName(item.full_name) : "";
      const dedupeKey = keyEmail
        ? `email:${keyEmail}`
        : `name:${keyName}:pf:${item.id}`;

      if (seenKeys.has(dedupeKey) && keyEmail) {
        console.log(
          `[${index + 1}/${candidates.length}] PF#${item.id} skip (duplicate in batch)`,
        );
        stats.candidatesSkipped += 1;
        continue;
      }
      seenKeys.add(dedupeKey);

      try {
        await migrateCandidate({
          prisma,
          client,
          apiKey,
          listItem: item,
          vacanciesById,
          pipelines,
          dryRun: options.dryRun,
          stats,
          index,
          total: candidates.length,
        });
      } catch (error) {
        stats.errors.push({
          at: new Date().toISOString(),
          peopleforceCandidateId: item.id,
          message: error instanceof Error ? error.message : String(error),
        });
        console.error(
          `[${index + 1}/${candidates.length}] PF#${item.id} ERROR:`,
          error instanceof Error ? error.message : error,
        );
      }
    }
  } finally {
    writeFileSync(ERRORS_FILE, JSON.stringify(stats.errors, null, 2), "utf8");
    if (prisma) await prisma.$disconnect();
  }

  console.log("\n── Migration summary ──");
  console.log(JSON.stringify({ ...stats, errors: stats.errors.length }, null, 2));
  console.log(`Errors written to ${ERRORS_FILE}`);
  if (options.dryRun) {
    console.log(
      "Dry run — no DB writes / Supabase uploads (resume_url resolve only).",
    );
  }
}

main().catch((error) => {
  console.error("Fatal:", error);
  writeFileSync(
    ERRORS_FILE,
    JSON.stringify(
      [
        {
          at: new Date().toISOString(),
          message: error instanceof Error ? error.message : String(error),
        },
      ],
      null,
      2,
    ),
    "utf8",
  );
  process.exitCode = 1;
});
