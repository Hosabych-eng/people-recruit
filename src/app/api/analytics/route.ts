import type { Prisma } from "@prisma/client";
import { WorkforceEventType } from "@prisma/client";
import prisma from "@/lib/prisma";
import { ApiError, errorResponse, jsonResponse } from "@/lib/api/response";
import type { SessionUser } from "@/lib/auth-session";
import { requireSessionUser } from "@/lib/auth/server";

const EVENT_TYPES = Object.values(WorkforceEventType);

function workforceEventScope(session: SessionUser): Prisma.WorkforceEventWhereInput {
  if (session.role === "ADMIN") return {};

  return {
    OR: [
      { candidate: { recruiterId: session.id } },
      { job: { recruiters: { some: { id: session.id } } } },
    ],
  };
}

function parseDateParam(value: string | null, field: string): Date {
  if (!value) {
    throw new ApiError(400, `Query parameter "${field}" is required`);
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ApiError(400, `Query parameter "${field}" must be a valid date`);
  }

  return date;
}

function startOfDay(date: Date) {
  const next = new Date(date);
  next.setHours(0, 0, 0, 0);
  return next;
}

function endOfDay(date: Date) {
  const next = new Date(date);
  next.setHours(23, 59, 59, 999);
  return next;
}

function formatDayKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

export async function GET(request: Request) {
  try {
    const session = await requireSessionUser();
    const { searchParams } = new URL(request.url);
    const from = startOfDay(parseDateParam(searchParams.get("from"), "from"));
    const to = endOfDay(parseDateParam(searchParams.get("to"), "to"));

    if (from > to) {
      throw new ApiError(400, '"from" must be before or equal to "to"');
    }

    const events = await prisma.workforceEvent.findMany({
      where: {
        occurredAt: {
          gte: from,
          lte: to,
        },
        ...workforceEventScope(session),
      },
      orderBy: { occurredAt: "desc" },
      select: {
        id: true,
        type: true,
        personName: true,
        jobTitle: true,
        note: true,
        occurredAt: true,
      },
    });

    const summary = {
      recruitingIn: 0,
      recruitingOut: 0,
      onboarding: 0,
      offboarding: 0,
      total: events.length,
    };

    const timelineMap = new Map<
      string,
      {
        date: string;
        recruitingIn: number;
        recruitingOut: number;
        onboarding: number;
        offboarding: number;
      }
    >();

    for (const event of events) {
      switch (event.type) {
        case WorkforceEventType.RECRUITING_IN:
          summary.recruitingIn += 1;
          break;
        case WorkforceEventType.RECRUITING_OUT:
          summary.recruitingOut += 1;
          break;
        case WorkforceEventType.ONBOARDING:
          summary.onboarding += 1;
          break;
        case WorkforceEventType.OFFBOARDING:
          summary.offboarding += 1;
          break;
      }

      const dayKey = formatDayKey(event.occurredAt);
      const dayEntry = timelineMap.get(dayKey) ?? {
        date: dayKey,
        recruitingIn: 0,
        recruitingOut: 0,
        onboarding: 0,
        offboarding: 0,
      };

      switch (event.type) {
        case WorkforceEventType.RECRUITING_IN:
          dayEntry.recruitingIn += 1;
          break;
        case WorkforceEventType.RECRUITING_OUT:
          dayEntry.recruitingOut += 1;
          break;
        case WorkforceEventType.ONBOARDING:
          dayEntry.onboarding += 1;
          break;
        case WorkforceEventType.OFFBOARDING:
          dayEntry.offboarding += 1;
          break;
      }

      timelineMap.set(dayKey, dayEntry);
    }

    const timeline = [...timelineMap.values()].sort((a, b) =>
      a.date.localeCompare(b.date),
    );

    return jsonResponse({
      period: {
        from: from.toISOString(),
        to: to.toISOString(),
      },
      summary,
      timeline,
      recentEvents: events.slice(0, 12),
      categories: [
        {
          key: "recruitingIn",
          label: "Нові заявки",
          description: "Кандидати увійшли до воронки найму",
          type: WorkforceEventType.RECRUITING_IN,
        },
        {
          key: "recruitingOut",
          label: "Закриті заявки",
          description: "Відмови, відкликання або видалення з воронки",
          type: WorkforceEventType.RECRUITING_OUT,
        },
        {
          key: "onboarding",
          label: "Онбординг",
          description: "Люди, які завершили найм і розпочали адаптацію",
          type: WorkforceEventType.ONBOARDING,
        },
        {
          key: "offboarding",
          label: "Офбординг",
          description: "Люди, які залишили компанію за період",
          type: WorkforceEventType.OFFBOARDING,
        },
      ],
      eventTypes: EVENT_TYPES,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
