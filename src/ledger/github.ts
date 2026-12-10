export interface GitHubResponse {
  status: number;
  body: unknown;
}

export interface GitHubTransport {
  get(path: string): Promise<GitHubResponse>;
}

export type PromotionCheck =
  | {
      ok: true;
      author: string;
      permission: string;
      approved: boolean;
    }
  | {
      ok: false;
      code: string;
      message: string;
    };

const WRITE_PERMISSIONS = new Set(["admin", "write", "maintain"]);

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function login(value: unknown): string | null {
  const item = record(value);
  return item !== null && typeof item.user === "object" && item.user !== null
    ? stringField(record(item.user), "login")
    : null;
}

function stringField(value: Record<string, unknown> | null, key: string): string | null {
  if (value === null) return null;
  const raw = value[key];
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

function failed(code: string, message: string): PromotionCheck {
  return { ok: false, code, message };
}

function statusFailure(status: number, what: string): PromotionCheck {
  if (status === 401 || status === 403) {
    return failed("promotion.online_auth", `GitHub denied ${what} (HTTP ${status}); check the token and rate limit`);
  }
  if (status === 404) {
    return failed("promotion.pr_missing", `${what} was not found (HTTP 404)`);
  }
  return failed("promotion.online_error", `GitHub returned HTTP ${status} for ${what}`);
}

export async function verifyPromotionReview(
  transport: GitHubTransport,
  input: { repo: string; pr: number; reviewer: string },
): Promise<PromotionCheck> {
  const reviewer = input.reviewer.toLowerCase();
  try {
    const pr = await transport.get(`/repos/${input.repo}/pulls/${input.pr}`);
    if (pr.status < 200 || pr.status >= 300) return statusFailure(pr.status, `PR ${input.repo}#${input.pr}`);
    const prBody = record(pr.body);
    const author = prBody === null ? null : login(pr.body);
    if (author === null) {
      return failed("promotion.online_error", `PR ${input.repo}#${input.pr} has no author login`);
    }
    if (author.toLowerCase() === reviewer) {
      return failed("promotion.self_review", `PR #${input.pr} was authored by its reviewer ${input.reviewer}`);
    }

    const reviews = await transport.get(`/repos/${input.repo}/pulls/${input.pr}/reviews?per_page=100`);
    if (reviews.status < 200 || reviews.status >= 300) return statusFailure(reviews.status, `reviews for PR #${input.pr}`);
    const reviewList = Array.isArray(reviews.body) ? reviews.body : [];
    let approved = false;
    for (const raw of reviewList) {
      const review = record(raw);
      if (review === null) continue;
      if (login(review)?.toLowerCase() === reviewer && stringField(review, "state")?.toUpperCase() === "APPROVED") {
        approved = true;
        break;
      }
    }

    const permissionResponse = await transport.get(`/repos/${input.repo}/collaborators/${encodeURIComponent(input.reviewer)}/permission`);
    if (permissionResponse.status < 200 || permissionResponse.status >= 300) {
      return statusFailure(permissionResponse.status, `permission for ${input.reviewer}`);
    }
    const permissionBody = record(permissionResponse.body);
    const permission = stringField(permissionBody, "permission")?.toLowerCase() ?? "";
    if (permission.length === 0) {
      return failed("promotion.online_error", `GitHub returned no permission for ${input.reviewer}`);
    }
    if (!approved && !WRITE_PERMISSIONS.has(permission)) {
      return failed(
        "promotion.reviewer_unprivileged",
        `${input.reviewer} has ${permission} permission and has not approved PR #${input.pr}`,
      );
    }

    return { ok: true, author, permission, approved };
  } catch (caught) {
    const detail = caught instanceof Error ? caught.message : String(caught);
    return failed("promotion.online_error", `GitHub request failed: ${detail}`);
  }
}
