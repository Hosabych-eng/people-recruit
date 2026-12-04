import type { Prisma } from "@prisma/client";
import { ApiError } from "@/lib/api/response";
import type { SessionUser } from "@/lib/auth-session";

export function recruiterCandidateFilter(
  user: SessionUser,
): Prisma.CandidateWhereInput {
  if (user.role === "ADMIN") return {};
  return { recruiterId: user.id };
}

export function recruiterJobFilter(user: SessionUser): Prisma.JobWhereInput {
  if (user.role === "ADMIN") return {};
  return {
    recruiters: {
      some: { id: user.id },
    },
  };
}

export function canAccessCandidate(
  candidate: { recruiterId: string | null },
  user: SessionUser,
): boolean {
  if (user.role === "ADMIN") return true;
  return candidate.recruiterId === user.id;
}

export function assertCandidateAccess(
  candidate: { recruiterId: string | null },
  user: SessionUser,
) {
  if (!canAccessCandidate(candidate, user)) {
    throw new ApiError(403, "Немає доступу до цього кандидата");
  }
}

export function assertJobAccess(
  job: { recruiters: { id: string }[] },
  user: SessionUser,
) {
  if (user.role === "ADMIN") return;
  if (!job.recruiters.some((recruiter) => recruiter.id === user.id)) {
    throw new ApiError(403, "Немає доступу до цієї вакансії");
  }
}
