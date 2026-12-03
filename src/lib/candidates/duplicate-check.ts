import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { canAccessCandidate } from "@/lib/auth/access";
import type { SessionUser } from "@/lib/auth-session";
import { serializeCandidateTestAssignment } from "@/lib/test-assignments";
import {
  normalizeEmail,
  normalizeProfileUrl,
} from "@/lib/candidates/import-parser";

export type CandidateDuplicateHistory = {
  lastEmail: {
    sentAt: string;
    status: string;
    subject: string;
  } | null;
  lastTestAssignment: {
    templateTitle: string;
    status: string;
    sentAt: string | null;
  } | null;
};

const candidateInclude = {
  stage: true,
  job: {
    select: { id: true, title: true, status: true },
  },
} as const;

function normalizePhone(phone?: string | null) {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 7 ? digits : null;
}

async function findCandidateByNormalizedPhone(phoneDigits: string) {
  // DB-side digit normalization — avoid loading every phone into memory.
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`
      SELECT id
      FROM candidates
      WHERE phone IS NOT NULL
        AND regexp_replace(phone, '\\D', '', 'g') = ${phoneDigits}
      LIMIT 1
    `,
  );

  const id = rows[0]?.id;
  if (!id) return null;

  return prisma.candidate.findUnique({
    where: { id },
    include: candidateInclude,
  });
}

export async function findDuplicateCandidate(input: {
  email?: string;
  phone?: string;
  resumeLink?: string;
}) {
  const email = input.email ? normalizeEmail(input.email) : null;
  const phone = normalizePhone(input.phone);
  const profileUrl = input.resumeLink ? normalizeProfileUrl(input.resumeLink) : null;

  if (email) {
    const byEmail = await prisma.candidate.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      include: candidateInclude,
    });
    if (byEmail) return byEmail;
  }

  if (phone) {
    const byPhone = await findCandidateByNormalizedPhone(phone);
    if (byPhone) return byPhone;
  }

  if (!profileUrl) return null;

  const withProfiles = await prisma.candidate.findMany({
    where: { resumeLink: { not: null } },
    select: { id: true, resumeLink: true },
  });

  const matchedId = withProfiles.find(
    (candidate) =>
      candidate.resumeLink &&
      normalizeProfileUrl(candidate.resumeLink) === profileUrl,
  )?.id;

  if (!matchedId) return null;

  return prisma.candidate.findUnique({
    where: { id: matchedId },
    include: candidateInclude,
  });
}

export async function getCandidateDuplicateHistory(
  candidateId: string,
): Promise<CandidateDuplicateHistory> {
  const [lastEmail, lastTestAssignment] = await Promise.all([
    prisma.emailMessage.findFirst({
      where: { candidateId, direction: "OUTBOUND" },
      orderBy: { sentAt: "desc" },
      select: {
        sentAt: true,
        status: true,
        subject: true,
      },
    }),
    prisma.candidateTestAssignment.findFirst({
      where: { candidateId },
      orderBy: { createdAt: "desc" },
      include: { template: true },
    }),
  ]);

  return {
    lastEmail: lastEmail
      ? {
          sentAt: lastEmail.sentAt.toISOString(),
          status: lastEmail.status,
          subject: lastEmail.subject,
        }
      : null,
    lastTestAssignment: lastTestAssignment
      ? {
          templateTitle: lastTestAssignment.template.title,
          status: lastTestAssignment.status,
          sentAt: lastTestAssignment.sentAt?.toISOString() ?? null,
        }
      : null,
  };
}

/** Opaque flag only when caller lacks access; ADMIN / owner get full payload. */
export async function buildDuplicateCheckPayload(
  duplicate: NonNullable<Awaited<ReturnType<typeof findDuplicateCandidate>>>,
  session: SessionUser,
) {
  if (!canAccessCandidate(duplicate, session)) {
    return { isDuplicate: true as const };
  }

  const history = await getCandidateDuplicateHistory(duplicate.id);
  return {
    isDuplicate: true as const,
    candidate: duplicate,
    history,
  };
}

export { serializeCandidateTestAssignment };
