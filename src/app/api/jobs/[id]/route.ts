import prisma from "@/lib/prisma";
import { getJobOrThrow } from "@/lib/api/helpers";
import { assertJobAccess } from "@/lib/auth/access";
import { requireAdminUser, requireSessionUser } from "@/lib/auth/server";
import {
  ApiError,
  errorResponse,
  jsonResponse,
  parseJsonBody,
} from "@/lib/api/response";
import { parseUpdateJobBody } from "@/lib/api/validation";
import { noteHtmlIsEmpty, sanitizeNoteHtml } from "@/lib/note-html";

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function GET(_request: Request, context: RouteContext) {
  try {
    const session = await requireSessionUser();
    const { id } = await context.params;

    // Single query: access check + detail payload (avoids getJobOrThrow + findUnique waterfall)
    const jobWithCounts = await prisma.job.findUnique({
      where: { id },
      include: {
        recruiters: { select: { id: true } },
        stages: {
          orderBy: { orderInPipeline: "asc" },
          include: {
            _count: {
              select: { candidates: true },
            },
          },
        },
        _count: {
          select: { candidates: true },
        },
      },
    });

    if (!jobWithCounts) {
      throw new ApiError(404, "Job not found");
    }
    assertJobAccess(jobWithCounts, session);

    return jsonResponse(jobWithCounts);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const session = await requireSessionUser();
    const { id } = await context.params;
    await getJobOrThrow(id, session);

    const body = await parseJsonBody<Record<string, unknown>>(request);
    const updates = parseUpdateJobBody(body);

  if (updates.description !== undefined) {
    const description = sanitizeNoteHtml(updates.description);
    updates.description = noteHtmlIsEmpty(description) ? "" : description;
  }

    const updateKeys = Object.keys(updates);
    const isStatusOnly = updateKeys.length === 1 && updateKeys[0] === "status";
    if (!isStatusOnly && session.role !== "ADMIN") {
      throw new ApiError(
        403,
        "Only admins can update vacancy fields other than status",
      );
    }

    const { recruiterIds, status, ...rest } = updates;

    const job = await prisma.job.update({
      where: { id },
      data: {
        ...rest,
        ...(recruiterIds
          ? {
              recruiters: {
                set: recruiterIds.map((id) => ({ id })),
              },
            }
          : {}),
        ...(status === "OPEN" ? { openedAt: new Date() } : {}),
      },
      include: {
        recruiters: { select: { id: true } },
        stages: {
          orderBy: { orderInPipeline: "asc" },
        },
      },
    });

    return jsonResponse(job);
  } catch (error) {
    if (error instanceof ApiError) return errorResponse(error);
    return errorResponse(error);
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    await requireAdminUser();
    const { id } = await context.params;

    const job = await prisma.job.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        _count: {
          select: {
            candidates: true,
            applications: true,
          },
        },
      },
    });

    if (!job) {
      throw new ApiError(404, "Job not found");
    }

    const candidateCount = job._count.candidates;
    const applicationCount = job._count.applications;

    // Candidates reference stages with onDelete: Restrict — refuse instead of cascading into FK errors.
    if (candidateCount > 0 || applicationCount > 0) {
      const parts: string[] = [];
      if (candidateCount > 0) {
        parts.push(`${candidateCount} кандидатів`);
      }
      if (applicationCount > 0) {
        parts.push(`${applicationCount} вакансій`);
      }
      throw new ApiError(
        409,
        `Неможливо видалити: у воронці є ${parts.join("/")}`,
      );
    }

    // DRAFT jobs are hiring-pipeline templates used when creating vacancies.
    if (job.status === "DRAFT") {
      const draftCount = await prisma.job.count({ where: { status: "DRAFT" } });
      if (draftCount <= 1) {
        throw new ApiError(
          400,
          "Неможливо видалити єдину воронку найму. Створіть іншу перед видаленням.",
        );
      }
    }

    // Stages cascade via Prisma onDelete: Cascade on Stage.jobId.
    await prisma.job.delete({ where: { id } });

    return jsonResponse({ success: true });
  } catch (error) {
    return errorResponse(error);
  }
}
