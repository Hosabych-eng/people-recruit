const PEOPLEFORCE_API_BASE =
  process.env.PEOPLEFORCE_API_BASE ?? "https://app.peopleforce.io/api/public/v3";

type PeopleForceListResponse<T> = {
  data: T[];
  metadata?: {
    pagination?: {
      page?: number;
      pages?: number;
      count?: number;
      items?: number;
    };
  };
  /** Legacy shape (some older payloads). */
  pagination?: {
    page?: number;
    pages?: number;
    count?: number;
    items?: number;
  };
};

export type PeopleForceVacancy = {
  id: number;
  title: string;
  description?: string | null;
  state?: string;
  pipeline_id?: number | string | null;
};

export type PeopleForcePipelineStage = {
  id: number | string;
  name: string;
  position?: number | string;
};

export type PeopleForcePipeline = {
  id: number | string;
  name: string;
  stages?: PeopleForcePipelineStage[];
};

export type PeopleForceApplicant = {
  id: number;
  full_name?: string;
  email?: string | null;
  phone_numbers?: { number?: string }[] | string[];
};

export type PeopleForceCandidateApplication = {
  id: number;
  disqualified_at?: string | null;
  vacancy?: { id?: number; title?: string } | null;
  pipeline_state?: { id?: number | string; name?: string } | null;
  created_at?: string;
  updated_at?: string;
};

export type PeopleForceApplication = {
  id: number;
  applicant: PeopleForceApplicant;
  pipeline_state?: { id: number | string; name: string } | null;
  disqualified_at?: string | null;
  created_at: string;
  updated_at: string;
};

export type PeopleForceResumeObject = {
  url?: string;
  file_name?: string;
  content_type?: string;
};

export type PeopleForceCandidate = {
  id: number;
  full_name?: string;
  email?: string | null;
  phone_numbers?: { number?: string }[] | string[];
  /**
   * List endpoint returns boolean `true` when a CV exists.
   * Detail may still expose a nested object in some tenants.
   */
  resume?: boolean | PeopleForceResumeObject | null;
  /** Present on GET /recruitment/candidates/{id}. */
  resume_url?: string | null;
  cover_letter?: string | null;
  desired_salary?: number | null;
  desired_salary_currency?: string | null;
  currency_code?: string | null;
  urls?: string[] | null;
  location?: string | null;
  skills?: string[] | null;
  position?: string | null;
  telegram_username?: string | null;
  applications?: PeopleForceCandidateApplication[] | null;
  vacancy_id?: number | null;
  vacancy?: { id?: number; title?: string } | null;
  job?: { id?: number; title?: string } | null;
};

/** List-endpoint candidate row (may be thinner than getCandidate details). */
export type PeopleForceCandidateListItem = PeopleForceCandidate;

export type PeopleForceCandidateNote = {
  id: number;
  comment?: string;
  created_at?: string;
  author?: { full_name?: string } | null;
};

function resolvePagination(
  payload: PeopleForceListResponse<unknown>,
): { page: number; pages: number } {
  const pagination = payload.metadata?.pagination ?? payload.pagination;
  return {
    page: pagination?.page ?? 1,
    pages: pagination?.pages ?? 1,
  };
}

export class PeopleForceClient {
  constructor(private readonly apiToken: string) {}

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${PEOPLEFORCE_API_BASE}${path}`, {
      ...init,
      headers: {
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0",
        "X-API-KEY": this.apiToken,
        ...(init?.headers ?? {}),
      },
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`PeopleForce API ${response.status}: ${body.slice(0, 240)}`);
    }

    return response.json() as Promise<T>;
  }

  private async listAll<T>(
    path: string,
    options?: { delayMs?: number; maxItems?: number },
  ): Promise<T[]> {
    const items: T[] = [];
    let page = 1;
    let pages = 1;
    const delayMs = options?.delayMs ?? 0;

    while (page <= pages) {
      if (page > 1 && delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }

      const separator = path.includes("?") ? "&" : "?";
      const payload = await this.request<PeopleForceListResponse<T>>(
        `${path}${separator}page=${page}`,
      );
      items.push(...(payload.data ?? []));
      const pagination = resolvePagination(payload);
      pages = pagination.pages;
      page += 1;

      if (options?.maxItems != null && items.length >= options.maxItems) {
        return items.slice(0, options.maxItems);
      }
    }

    return items;
  }

  listVacancies(options?: { delayMs?: number }) {
    return this.listAll<PeopleForceVacancy>("/recruitment/vacancies", options);
  }

  listPipelines(options?: { delayMs?: number }) {
    return this.listAll<PeopleForcePipeline>("/recruitment/pipelines", options);
  }

  listVacancyApplications(vacancyId: number, options?: { delayMs?: number }) {
    return this.listAll<PeopleForceApplication>(
      `/recruitment/vacancies/${vacancyId}/applications`,
      options,
    );
  }

  /** Paginated candidates list (`/recruitment/candidates`). Default 250ms between pages. */
  listCandidates(options?: { delayMs?: number; maxItems?: number }) {
    return this.listAll<PeopleForceCandidateListItem>("/recruitment/candidates", {
      delayMs: options?.delayMs ?? 250,
      maxItems: options?.maxItems,
    });
  }

  getCandidate(candidateId: number) {
    return this.request<{ data: PeopleForceCandidate }>(`/recruitment/candidates/${candidateId}`).then(
      (payload) => payload.data,
    );
  }

  listCandidateNotes(candidateId: number, options?: { delayMs?: number }) {
    return this.listAll<PeopleForceCandidateNote>(
      `/recruitment/candidates/${candidateId}/notes`,
      options,
    );
  }
}
