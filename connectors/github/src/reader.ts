import { z } from 'zod/v3';
import {
  githubRepo,
  fullCommitId,
  type DevBranches,
  type DevCheck,
  type ReviewSnapshot,
} from '@letsdev-it/capy-node';

const commitSha = z.string().regex(fullCommitId);
const ref = z.object({
  ref: z.string(),
  repo: z.object({ full_name: z.string() }).nullable(),
});
const pullRequests = z.array(
  z.object({
    number: z.number(),
    state: z.enum(['open', 'closed']),
    draft: z.boolean(),
    head: ref.extend({ sha: commitSha }),
    base: ref,
  }),
);

/** A token for one repository (an `capy-app` installation token), or a fixed one in tests. */
export type GithubToken = string | ((slug: string) => Promise<string>);

const reviewUser = z.object({ login: z.string(), type: z.string() }).nullable();
const reviewSchema = z.object({
  id: z.number(),
  user: reviewUser,
  state: z.string(),
  commit_id: z.string().nullish(),
  body: z.string().nullish(),
});
const reviewComment = z.object({
  pull_request_review_id: z.number(),
  user: reviewUser,
  body: z.string(),
  commit_id: z.string(),
  path: z.string(),
  line: z.number().nullish(),
  original_line: z.number().nullish(),
});
const isHuman = (user: z.infer<typeof reviewUser>) =>
  user?.type === 'User' && !user.login.toLowerCase().endsWith('[bot]');

/** Read-only GitHub requests. Authentication/transport/schema failures are never absence. */
export class GithubReader {
  constructor(
    private readonly token?: GithubToken,
    private readonly request = fetch,
    private readonly checksToken: GithubToken | undefined = token,
    private readonly developerBotLogin?: () => Promise<string | undefined>,
  ) {}

  private async get(
    url: URL,
    slug: string,
    credential = this.token,
    query?: object,
  ) {
    const token =
      typeof credential === 'function' ? await credential(slug) : credential;
    return this.request(url, {
      method: query ? 'POST' : 'GET',
      ...(query ? { body: JSON.stringify(query) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: {
        Accept: 'application/vnd.github+json',
        ...(query ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
  }

  /** A PR already provides the head branch and SHA; check the branch separately before a PR exists. */
  private async checkBranch(slug: string, branch: string) {
    const url = new URL(
      `https://api.github.com/repos/${slug}/branches/${encodeURIComponent(
        branch,
      )}`,
    );
    try {
      const response = await this.get(url, slug);
      if (response.status === 404) return { branchState: 'missing' as const };
      if (!response.ok) return { branchState: 'unavailable' as const };
      const parsed = z
        .object({
          name: z.literal(branch),
          commit: z.object({ sha: commitSha }),
        })
        .parse(await response.json());
      return {
        branchState: 'published' as const,
        branchSha: parsed.commit.sha,
      };
    } catch {
      return { branchState: 'unavailable' as const };
    }
  }

  /** The last commit of a branch, for work that only reads it. */
  async head(repo: string, branch: string): Promise<string | undefined> {
    const slug = githubRepo(repo);
    if (!slug) throw new Error('Invalid GitHub repository');
    const { branchState, branchSha } = await this.checkBranch(slug, branch);
    if (branchState === 'unavailable')
      throw new Error(`GitHub did not say what is on ${branch}`);
    return branchSha;
  }

  /** GitHub returns reviews oldest first. Never infer approval from a successful REV run. */
  async approvedReview(
    repo: string,
    pr: NonNullable<DevCheck['pr']>,
    login: string,
    name: string,
    since: Date,
  ) {
    const slug = githubRepo(repo);
    if (!slug) return undefined;
    const url = new URL(
      `https://api.github.com/repos/${slug}/pulls/${pr.number}/reviews`,
    );
    url.searchParams.set('per_page', '100');
    let approval: number | undefined;
    for (let page = 1; ; page++) {
      url.searchParams.set('page', String(page));
      const response = await this.get(url, slug);
      if (!response.ok)
        throw new Error(`GitHub reviews returned HTTP ${response.status}`);
      const reviews = z
        .array(
          z.object({
            id: z.number(),
            user: z.object({ login: z.string() }).nullable(),
            state: z.string(),
            commit_id: z.string().nullish(),
            body: z.string().nullish(),
            submitted_at: z.string().nullish(),
          }),
        )
        .parse(await response.json());
      for (const review of reviews) {
        if (review.user?.login !== login || review.state === 'PENDING')
          continue;
        // The REV app is shared. Match the runner's signed-off name and this run.
        const submitted = Date.parse(review.submitted_at ?? '');
        approval =
          review.state === 'APPROVED' &&
          review.commit_id === pr.sha &&
          submitted >= Math.floor(since.getTime() / 1000) * 1000 &&
          review.body?.trimEnd().split(/\r?\n/).at(-1) ===
            `Reviewed by ${name} 🦫`
            ? review.id
            : undefined;
      }
      if (!response.headers.get('link')?.includes('rel="next"'))
        return approval;
    }
  }

  /** Return the formal REV change request for this run and revision. */
  async reviewerRequest(
    repo: string,
    pr: NonNullable<DevCheck['pr']>,
    login: string,
    name: string,
    since: Date,
  ): Promise<{ id: string; feedback: string } | undefined> {
    const slug = githubRepo(repo);
    if (
      !slug ||
      !fullCommitId.test(pr.sha) ||
      !Number.isSafeInteger(pr.number) ||
      pr.number <= 0 ||
      !Number.isFinite(since.getTime())
    )
      return undefined;
    const reviews = await this.pages(
      slug,
      `pulls/${pr.number}/reviews`,
      z.array(
        reviewSchema.extend({
          submitted_at: z.string().nullish(),
        }),
      ),
    );
    const latest = reviews
      .filter(
        review =>
          review.user?.type === 'Bot' &&
          review.user.login.toLowerCase() === login.toLowerCase() &&
          review.state !== 'PENDING',
      )
      .at(-1);
    if (
      !latest ||
      latest.state !== 'CHANGES_REQUESTED' ||
      latest.commit_id !== pr.sha ||
      !(
        Date.parse(latest.submitted_at ?? '') >=
        Math.floor(since.getTime() / 1000) * 1000
      ) ||
      latest.body?.trimEnd().split(/\r?\n/).at(-1) !== `Reviewed by ${name} 🦫`
    )
      return undefined;
    const comments = await this.pages(
      slug,
      `pulls/${pr.number}/reviews/${latest.id}/comments`,
      z.array(reviewComment),
    );
    const feedback = [
      latest.body.trim(),
      ...comments
        .filter(
          comment =>
            comment.pull_request_review_id === latest.id &&
            comment.commit_id === pr.sha &&
            comment.user?.type === 'Bot' &&
            comment.user.login.toLowerCase() === login.toLowerCase(),
        )
        .map(
          comment =>
            `${comment.path}:${comment.line ?? comment.original_line ?? '?'}: ${
              comment.body
            }`,
        ),
    ].join('\n\n');
    return { id: String(latest.id), feedback };
  }

  private async pages<T>(
    slug: string,
    path: string,
    schema: z.ZodType<T[], z.ZodTypeDef, unknown>,
    token = this.token,
  ) {
    const url = new URL(`https://api.github.com/repos/${slug}/${path}`);
    url.searchParams.set('per_page', '100');
    const items: T[] = [];
    for (let page = 1; ; page++) {
      url.searchParams.set('page', String(page));
      const response = await this.get(url, slug, token);
      if (!response.ok)
        throw new Error(`GitHub returned HTTP ${response.status}`);
      items.push(...schema.parse(await response.json()));
      if (!response.headers.get('link')?.includes('rel="next"')) return items;
    }
  }

  private async aggregateDecision(
    slug: string,
    pr: NonNullable<DevCheck['pr']>,
  ) {
    const [owner, name] = slug.split('/');
    const response = await this.get(
      new URL('https://api.github.com/graphql'),
      slug,
      this.token,
      {
        query: `query PullRequestDecision($owner: String!, $name: String!, $number: Int!) {
        repository(owner: $owner, name: $name) {
          pullRequest(number: $number) { headRefOid reviewDecision mergeable }
        }
      }`,
        variables: { owner, name, number: pr.number },
      },
    );
    if (!response.ok)
      throw new Error(
        `GitHub review decision returned HTTP ${response.status}`,
      );
    const result = z
      .object({
        errors: z.array(z.unknown()).optional(),
        data: z.object({
          repository: z.object({
            pullRequest: z.object({
              headRefOid: commitSha,
              reviewDecision: z
                .enum(['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'])
                .nullable(),
              mergeable: z
                .enum(['MERGEABLE', 'CONFLICTING', 'UNKNOWN'])
                .nullish(),
            }),
          }),
        }),
      })
      .parse(await response.json());
    const pull = result.data.repository.pullRequest;
    if (result.errors?.length || pull.headRefOid !== pr.sha)
      throw new Error(
        'Review decision is unavailable for the current revision',
      );
    // GitHub computes mergeability lazily: UNKNOWN is normal after a push.
    let mergeable: ReviewSnapshot['mergeable'] = 'unknown';
    if (pull.mergeable === 'CONFLICTING') mergeable = 'conflicting';
    if (pull.mergeable === 'MERGEABLE') mergeable = 'mergeable';
    return { reviewDecision: pull.reviewDecision, mergeable };
  }

  private async checks(
    slug: string,
    sha: string,
  ): Promise<Pick<ReviewSnapshot, 'checks' | 'checksRunning'>> {
    try {
      const runs = await this.pages(
        slug,
        `commits/${sha}/check-runs`,
        z
          .object({
            check_runs: z.array(
              z.object({
                name: z.string(),
                status: z.string(),
                conclusion: z.string().nullable(),
                html_url: z.string().nullish(),
              }),
            ),
          })
          .transform(data => data.check_runs),
        this.checksToken,
      );
      const statuses = await this.pages(
        slug,
        `commits/${sha}/statuses`,
        z.array(
          z.object({
            context: z.string(),
            state: z.string(),
            target_url: z.string().nullish(),
          }),
        ),
        this.checksToken,
      );
      // A job that needs another one has no check run until that one ends, but
      // its suite is not completed. Apps with nothing to say keep an empty one.
      const suites = await this.pages(
        slug,
        `commits/${sha}/check-suites`,
        z
          .object({
            check_suites: z.array(
              z.object({
                status: z.string().nullable(),
                latest_check_runs_count: z.number(),
              }),
            ),
          })
          .transform(data => data.check_suites),
        this.checksToken,
      );
      const latest = new Map<string, (typeof statuses)[number]>();
      for (const status of statuses)
        if (!latest.has(status.context)) latest.set(status.context, status);
      const link = (url?: string | null) => (url ? { url } : {});
      const checks = [
        ...runs.map(run => ({
          name: run.name,
          state: run.conclusion ?? run.status,
          ...link(run.html_url),
        })),
        ...Array.from(latest, ([name, { state, target_url: url }]) => ({
          name,
          state,
          ...link(url),
        })),
      ];
      const checksRunning = suites.some(
        s => s.status !== 'completed' && s.latest_check_runs_count > 0,
      );
      return { checks, ...(checksRunning ? { checksRunning } : {}) };
    } catch {
      return { checks: [{ name: 'CI', state: 'unknown' }] };
    }
  }

  /** Read the latest DEV response from PR discussion during this execution. */
  async developerResponse(
    repo: string,
    pr: NonNullable<DevCheck['pr']>,
    since: Date,
    until?: Date,
    name?: string,
  ): Promise<string | undefined> {
    const slug = githubRepo(repo);
    if (
      !slug ||
      !Number.isSafeInteger(pr.number) ||
      pr.number <= 0 ||
      !Number.isFinite(since.getTime()) ||
      (until !== undefined &&
        (!Number.isFinite(until.getTime()) || until < since))
    )
      return undefined;
    const login = await this.developerBotLogin?.();
    if (!login) return undefined;
    const comments = await this.pages(
      slug,
      `issues/${pr.number}/comments`,
      z.array(
        z.object({
          id: z.number(),
          user: reviewUser,
          body: z.string(),
          created_at: z.string(),
        }),
      ),
    );
    // GitHub timestamps have second precision. Edits to older comments do
    // not constitute a response to this execution.
    const cutoff = Math.floor(since.getTime() / 1000) * 1000;
    const end = until ? Math.floor(until.getTime() / 1000) * 1000 : Infinity;
    const recent = comments.filter(
      comment =>
        comment.user?.type === 'Bot' &&
        comment.user.login.toLowerCase() === login.toLowerCase() &&
        Date.parse(comment.created_at) >= cutoff &&
        Date.parse(comment.created_at) <= end &&
        comment.body.trim() &&
        (name === undefined ||
          comment.body.trimEnd().split(/\r?\n/).at(-1) ===
            `Implemented by ${name} 🦫`),
    );
    recent.sort(
      (a, b) =>
        Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id,
    );
    return recent[0]?.body.trim();
  }

  async reviewSnapshot(
    repo: string,
    pr: NonNullable<DevCheck['pr']>,
  ): Promise<ReviewSnapshot> {
    const slug = githubRepo(repo);
    if (
      !slug ||
      !fullCommitId.test(pr.sha) ||
      !Number.isSafeInteger(pr.number) ||
      pr.number <= 0
    )
      throw new Error('Invalid pull request');
    const path = `pulls/${pr.number}`;
    const [reviews, comments, requested] = await Promise.all([
      this.pages(slug, `${path}/reviews`, z.array(reviewSchema)),
      this.pages(slug, `${path}/comments`, z.array(reviewComment)),
      this.pages(
        slug,
        `${path}/requested_reviewers`,
        z
          .object({
            users: z.array(z.object({ login: z.string() })),
            teams: z.array(z.object({ slug: z.string() })),
          })
          .transform(data => [
            ...data.users.map(user => user.login),
            ...data.teams.map(team => team.slug),
          ]),
      ),
    ]);
    const current = reviews.filter(
      review =>
        review.commit_id === pr.sha &&
        review.user &&
        review.state !== 'PENDING',
    );
    // GitHub returns reviews in chronological order. A comment adds context
    // without replacing a reviewer's formal approval/request.
    const latest = new Map<string, z.infer<typeof reviewSchema>>();
    for (const review of current) {
      const name = review.user!.login;
      if (review.state !== 'COMMENTED' || !latest.has(name))
        latest.set(name, review);
    }
    const reviewers = [...latest.values()].map(review => ({
      name: review.user!.login,
      state: review.state,
    }));
    for (const name of requested) {
      if (!reviewers.some(reviewer => reviewer.name === name))
        reviewers.push({ name, state: 'PENDING' });
    }
    const activeRequests = [...latest.values()].filter(
      review => isHuman(review.user) && review.state === 'CHANGES_REQUESTED',
    );
    const requests: ReviewSnapshot['requests'] = [];
    if (activeRequests.length) {
      const discussion = await this.pages(
        slug,
        `issues/${pr.number}/comments`,
        z.array(
          z.object({
            user: reviewUser,
            body: z.string(),
          }),
        ),
      );
      const humanReviews = current.filter(
        review => isHuman(review.user) && review.state !== 'DISMISSED',
      );
      const humanComments = comments.filter(
        comment => comment.commit_id === pr.sha && isHuman(comment.user),
      );
      const activeIds = new Set(activeRequests.map(review => review.id));
      const summary = (review: z.infer<typeof reviewSchema>) =>
        `${review.user!.login} (${review.state}): ${review.body}`;
      const inline = (comment: z.infer<typeof reviewComment>) =>
        `${comment.user!.login} — ${comment.path}:${
          comment.line ?? comment.original_line ?? '?'
        }: ${comment.body}`;
      // Other comments provide shared context for the formal requests, once.
      const context = [
        ...humanReviews
          .filter(review => !activeIds.has(review.id) && review.body?.trim())
          .map(summary),
        ...humanComments
          .filter(comment => !activeIds.has(comment.pull_request_review_id))
          .map(inline),
        ...discussion
          .filter(comment => isHuman(comment.user) && comment.body.trim())
          .map(
            comment =>
              `${comment.user!.login} (PR discussion): ${comment.body}`,
          ),
      ];
      for (const review of activeRequests) {
        const feedback = [
          ...(review.body?.trim() ? [summary(review)] : []),
          ...humanComments
            .filter(comment => comment.pull_request_review_id === review.id)
            .map(inline),
          ...(requests.length ? [] : context),
        ].join('\n\n');
        requests.push({
          id: String(review.id),
          author: review.user!.login,
          feedback,
        });
      }
    }
    const checks = await this.checks(slug, pr.sha);
    // Verify the head after collecting reviews so a push during polling cannot
    // apply the old revision's decision to the freshly observed one.
    const { reviewDecision: aggregate, mergeable } =
      await this.aggregateDecision(slug, pr);
    const humanApproval = [...latest.values()].some(
      review => isHuman(review.user) && review.state === 'APPROVED',
    );
    let decision: ReviewSnapshot['decision'] = 'pending';
    if (requests.length || aggregate === 'CHANGES_REQUESTED')
      decision = 'changes_requested';
    else if (aggregate === 'APPROVED' && humanApproval) decision = 'approved';
    else if (aggregate === null) decision = 'unknown';
    return { decision, reviewers, ...checks, requests, mergeable };
  }

  async check(repo: string, dev: DevBranches): Promise<DevCheck> {
    const checkedAt = new Date().toISOString();
    const slug = githubRepo(repo);
    if (!slug)
      return {
        state: 'unavailable',
        checkedAt,
        error: 'Invalid GitHub repository',
      };
    try {
      const owner = slug.split('/')[0];
      const url = new URL(`https://api.github.com/repos/${slug}/pulls`);
      url.search = new URLSearchParams({
        state: 'all',
        head: `${owner}:${dev.branch}`,
        base: dev.baseBranch,
        per_page: '100',
      }).toString();
      const result = await this.get(url, slug);
      if (!result.ok) throw new Error(`GitHub returned HTTP ${result.status}`);
      const pulls = pullRequests
        .parse(await result.json())
        .filter(
          pr =>
            pr.head.ref === dev.branch &&
            pr.base.ref === dev.baseBranch &&
            pr.head.repo?.full_name.toLowerCase() === slug &&
            pr.base.repo?.full_name.toLowerCase() === slug,
        );
      const open = pulls.filter(pr => pr.state === 'open');
      if (open.length > 1)
        throw new Error('Multiple matching open pull requests');
      const pr = open[0] ?? pulls.sort((a, b) => b.number - a.number)[0];
      if (!open.length && result.headers.get('link')?.includes('rel="next"'))
        throw new Error('Incomplete GitHub results');
      if (!pr) {
        return {
          state: 'missing',
          checkedAt,
          ...(await this.checkBranch(slug, dev.branch)),
        };
      }
      const openState = pr.draft ? 'draft' : 'open';
      let merged: boolean | undefined;
      if (pr.state === 'closed') {
        const response = await this.get(
          new URL(`https://api.github.com/repos/${slug}/pulls/${pr.number}`),
          slug,
        );
        if (!response.ok)
          throw new Error(`GitHub returned HTTP ${response.status}`);
        const detail = z
          .object({
            state: z.literal('closed'),
            merged: z.boolean(),
            head: z.object({ sha: commitSha }),
          })
          .parse(await response.json());
        if (detail.head.sha !== pr.head.sha)
          throw new Error('Pull request revision changed');
        merged = detail.merged;
      }
      return {
        state: pr.state === 'closed' ? 'closed' : openState,
        checkedAt,
        pr: {
          number: pr.number,
          sha: pr.head.sha,
          ...(merged === undefined ? {} : { merged }),
          url: `https://github.com/${slug}/pull/${pr.number}`,
        },
      };
    } catch (error) {
      return {
        state: 'unavailable',
        checkedAt,
        error:
          error instanceof Error
            ? error.message.slice(0, 1000)
            : 'GitHub request failed',
      };
    }
  }
}
