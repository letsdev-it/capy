import { createHash } from 'node:crypto';
import { TextDecoder } from 'node:util';
import {
  ConflictError,
  InputError,
  NotAllowedError,
  NotFoundError,
} from '@backstage/errors';
import type {
  DraftPush,
  Proposal,
  Provider,
  Pull,
  Source,
} from '@letsdev-it/capy-specs-core';

type TreeEntry = {
  path: string;
  type: string;
  mode: string;
  sha: string;
};
type GitCommit = {
  sha: string;
  tree: { sha: string };
  message: string;
  parents?: { sha: string }[];
};
type GithubPull = {
  number: number;
  title: string;
  html_url: string;
  state: string;
  merged_at: string | null;
  body: string | null;
  draft?: boolean;
  node_id?: string;
  base?: { ref: string };
  head: { ref: string; sha: string; repo: { full_name: string } | null };
};

function validatePath(path: string) {
  if (
    path.split('/').some(part => !part || part === '.' || part === '..') ||
    /[\\\p{Cc}]/u.test(path)
  ) {
    throw new InputError('Invalid documentation path');
  }
}

function markdownPath(source: Source, path: string) {
  validatePath(path);
  if (!/\.md$/i.test(path)) throw new InputError('Expected a Markdown path');
  return source.directory ? `${source.directory}/${path}` : path;
}

function checkRevision(revision: string) {
  if (!/^(?:[\da-f]{40}|[\da-f]{64})$/i.test(revision)) {
    throw new InputError('Expected a Git commit SHA');
  }
}

function regularFile(entry: TreeEntry) {
  return entry.type === 'blob' && ['100644', '100755'].includes(entry.mode);
}

function pullView(pull: GithubPull): Pull {
  return {
    number: pull.number,
    title: pull.title,
    url: pull.html_url,
    revision: pull.head.sha,
    state: pull.merged_at ? 'merged' : pull.state,
    branch: pull.head.ref,
    ...(pull.draft === undefined ? {} : { draft: pull.draft }),
  };
}

class GithubError extends Error {
  constructor(readonly status: number) {
    super(`GitHub API returned HTTP ${status}`);
  }
}

export function createSpecsGithubProvider(options: {
  apiBaseUrl: string;
  token: (
    source: Source,
    access: 'read' | 'write',
  ) => Promise<string | undefined>;
  fetch?: typeof fetch;
}): Provider {
  const api = new URL(options.apiBaseUrl);
  if (
    api.protocol !== 'https:' ||
    api.username ||
    api.password ||
    api.search ||
    api.hash
  ) {
    throw new InputError('Expected an HTTPS GitHub API base URL');
  }
  const apiBase = api.href.replace(/\/+$/, '');
  const fetcher = options.fetch ?? fetch;

  async function connect(source: Source, access: 'read' | 'write' = 'read') {
    const [owner, name, extra] = source.repo.split('/');
    const repoPart = (value: string | undefined) =>
      value && /^[a-z\d_.-]+$/i.test(value) && value !== '.' && value !== '..';
    if (!repoPart(owner) || !repoPart(name) || extra !== undefined) {
      throw new InputError('Invalid GitHub repository');
    }
    if (source.directory) validatePath(source.directory);
    const token = await options.token(source, access);
    if (!token) throw new NotAllowedError('GitHub credentials are unavailable');
    const base = `${apiBase}/repos/${source.repo}`;

    async function send<T>(
      url: string,
      method: string,
      body?: unknown,
    ): Promise<T> {
      const response = await fetcher(url, {
        method,
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
      if ([401, 403].includes(response.status)) {
        throw new NotAllowedError('GitHub denied access to the repository');
      }
      if (!response.ok) throw new GithubError(response.status);
      return (await response.json()) as T;
    }

    function request<T>(
      path: string,
      body?: unknown,
      method = body === undefined ? 'GET' : 'POST',
    ) {
      return send<T>(`${base}${path}`, method, body);
    }

    function graphql<T>(query: string, variables: Record<string, string>) {
      const url = `${apiBase.replace(/\/api\/v3$/, '/api')}/graphql`;
      return send<{ data?: T; errors?: unknown[] }>(url, 'POST', {
        query,
        variables,
      });
    }

    async function* pages<T>(path: string, query: Record<string, string> = {}) {
      const limit = 100;
      for (let page = 1; ; page += 1) {
        const params = new URLSearchParams({
          ...query,
          per_page: String(limit),
          page: String(page),
        });
        const items = await request<T[]>(`${path}?${params}`);
        yield* items;
        if (items.length < limit) return;
      }
    }

    // Treat a branch as a ref, even when its name resembles a SHA or tag.
    async function head(branch: string) {
      validatePath(branch);
      try {
        const ref = await request<{ object: { sha: string } }>(
          `/git/ref/heads/${branch
            .split('/')
            .map(encodeURIComponent)
            .join('/')}`,
        );
        return ref.object.sha;
      } catch (error) {
        if (error instanceof GithubError && error.status === 404)
          return undefined;
        throw error;
      }
    }

    async function getCommit(revision: string) {
      checkRevision(revision);
      return request<GitCommit>(`/git/commits/${revision}`);
    }

    async function getTree(sha: string) {
      checkRevision(sha);
      const result = await request<{ tree: TreeEntry[]; truncated: boolean }>(
        `/git/trees/${sha}`,
      );
      if (result.truncated)
        throw new Error('GitHub truncated the repository tree');
      return result.tree;
    }

    async function locate(root: string, path: string) {
      const parts = path.split('/');
      let tree = root;
      for (const [index, part] of parts.entries()) {
        const entry = (await getTree(tree)).find(item => item.path === part);
        if (!entry || index === parts.length - 1) return entry;
        if (entry.type !== 'tree') return undefined;
        tree = entry.sha;
      }
      return undefined;
    }

    async function baseHead(branch: string) {
      const revision = await head(branch);
      if (!revision)
        throw new NotFoundError(
          'GitHub branch was not found or is inaccessible',
        );
      return revision;
    }

    return {
      owner,
      request,
      graphql,
      pages,
      head,
      getCommit,
      getTree,
      locate,
      baseHead,
    };
  }

  type Connection = Awaited<ReturnType<typeof connect>>;

  async function getFile(connection: Connection, tree: string, path: string) {
    const file = await connection.locate(tree, path);
    if (!file || !regularFile(file))
      throw new NotFoundError('Markdown file was not found');
    return file;
  }

  async function translateMissing<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof GithubError && error.status === 404) {
        throw new NotFoundError(
          'GitHub source was not found or is inaccessible',
        );
      }
      throw error;
    }
  }

  return {
    snapshot: source =>
      translateMissing(async () => {
        const connection = await connect(source);
        const branch =
          source.branch ||
          (await connection.request<{ default_branch: string }>(''))
            .default_branch;
        const revision = await connection.baseHead(branch);
        const commit = await connection.getCommit(revision);
        const directory = source.directory
          ? await connection.locate(commit.tree.sha, source.directory)
          : undefined;
        if (source.directory && directory?.type !== 'tree') {
          throw new NotFoundError('Documentation directory was not found');
        }
        const files: string[] = [];
        const pending = [
          { sha: directory?.sha ?? commit.tree.sha, prefix: '' },
        ];
        while (pending.length) {
          const { sha, prefix } = pending.pop()!;
          for (const entry of await connection.getTree(sha)) {
            const path = `${prefix}${entry.path}`;
            if (entry.type === 'tree')
              pending.push({ sha: entry.sha, prefix: `${path}/` });
            if (regularFile(entry) && /\.md$/i.test(path)) files.push(path);
          }
        }
        return { branch, revision, files: files.sort() };
      }),

    read: (source, path, revision) =>
      translateMissing(async () => {
        const fullPath = markdownPath(source, path);
        const connection = await connect(source);
        const commit = await connection.getCommit(revision);
        const file = await getFile(connection, commit.tree.sha, fullPath);
        checkRevision(file.sha);
        const blob = await connection.request<{
          content: string;
          encoding: string;
        }>(`/git/blobs/${file.sha}`);
        if (blob.encoding !== 'base64')
          throw new Error('Unexpected GitHub Markdown encoding');
        return new TextDecoder('utf-8', {
          fatal: true,
          ignoreBOM: true,
        }).decode(Buffer.from(blob.content, 'base64'));
      }),

    pulls: source =>
      translateMissing(async () => {
        const connection = await connect(source);
        const prefix = source.directory ? `${source.directory}/` : '';
        const inDocs = (path: string | undefined) => path?.startsWith(prefix);
        const pulls: Pull[] = [];
        for await (const pull of connection.pages<GithubPull>('/pulls', {
          state: 'all',
          base: source.branch,
        })) {
          let inspected = 0;
          for await (const file of connection.pages<{
            filename: string;
            previous_filename?: string;
          }>(`/pulls/${pull.number}/files`)) {
            inspected += 1;
            if (inDocs(file.filename) || inDocs(file.previous_filename)) {
              pulls.push(pullView(pull));
              inspected = 0;
              break;
            }
          }
          // GitHub caps this endpoint at 3,000 files.
          if (inspected >= 3000) {
            const details = await connection.request<{ changed_files: number }>(
              `/pulls/${pull.number}`,
            );
            if (details.changed_files > inspected) {
              throw new ConflictError(
                'GitHub did not return the complete pull request file list',
              );
            }
          }
        }
        return pulls;
      }),

    compare: (source, number, revision) =>
      translateMissing(async () => {
        checkRevision(revision);
        if (!Number.isSafeInteger(number) || number < 1) {
          throw new InputError('Expected a pull request number');
        }
        const connection = await connect(source);
        type PullDetails = GithubPull & {
          changed_files: number;
          base: { ref: string; sha: string };
        };
        type ChangedFile = {
          filename: string;
          previous_filename?: string;
          patch?: string;
          additions: number;
          deletions: number;
        };
        const endpoint = `/pulls/${number}`;
        const before = await connection.request<PullDetails>(endpoint);
        if (before.base.ref !== source.branch) {
          throw new NotFoundError(
            'Pull request does not target the documentation branch',
          );
        }
        if (before.head.sha !== revision)
          throw new ConflictError('The pull request revision changed');
        const prefix = source.directory ? `${source.directory}/` : '';
        const inDocs = (path: string | undefined): path is string =>
          Boolean(path?.startsWith(prefix) && /\.md$/i.test(path));
        const changes = [];
        let count = 0;
        for await (const file of connection.pages<ChangedFile>(
          `${endpoint}/files`,
        )) {
          count += 1;
          const path = inDocs(file.filename)
            ? file.filename
            : file.previous_filename;
          if (!inDocs(path)) continue;
          const lines = file.patch?.split('\n') ?? [];
          const additions = lines.filter(line => line.startsWith('+')).length;
          const deletions = lines.filter(line => line.startsWith('-')).length;
          if (additions !== file.additions || deletions !== file.deletions) {
            throw new ConflictError(
              'GitHub did not return a complete Markdown diff',
            );
          }
          const relative = path.slice(prefix.length);
          validatePath(relative);
          changes.push({ path: relative, patch: file.patch ?? '' });
        }
        const after = await connection.request<PullDetails>(endpoint);
        if (
          after.head.sha !== revision ||
          after.base.ref !== before.base.ref ||
          after.base.sha !== before.base.sha ||
          after.changed_files !== before.changed_files
        ) {
          throw new ConflictError(
            'The pull request changed while reading its diff',
          );
        }
        if (count !== before.changed_files) {
          throw new ConflictError(
            'GitHub did not return the complete pull request file list',
          );
        }
        return changes;
      }),

    history: (source, path) =>
      translateMissing(async () => {
        const fullPath = markdownPath(source, path);
        const connection = await connect(source);
        const revision = await connection.baseHead(source.branch);
        const entries = [];
        for await (const commit of connection.pages<{
          sha: string;
          html_url: string;
          author?: { login: string } | null;
          commit: {
            message: string;
            author?: { name: string } | null;
            committer: { date: string };
          };
        }>('/commits', { sha: revision, path: fullPath })) {
          entries.push({
            revision: commit.sha,
            title: commit.commit.message.split('\n')[0],
            url: commit.html_url,
            date: commit.commit.committer.date,
            backstageUser:
              /\nBackstage-User: (user:[\w.-]+\/[\w.-]+)\nCapy-Specs-Request: [a-f0-9]{64}\n?$/u.exec(
                commit.commit.message,
              )?.[1],
            author: commit.commit.author?.name?.trim() || commit.author?.login,
          });
        }
        return entries;
      }),

    propose: (source, proposal) =>
      translateMissing(async () => {
        const fullPath = markdownPath(source, proposal.path);
        checkRevision(proposal.revision);
        if (!proposal.requestId.trim() || !proposal.title.trim()) {
          throw new InputError('Expected a request ID and proposal title');
        }
        const connection = await connect(source, 'write');
        return propose(connection, source, fullPath, proposal);
      }),

    drafts: source =>
      translateMissing(async () => {
        const connection = await connect(source);
        const drafts: Pull[] = [];
        for await (const pull of connection.pages<GithubPull>('/pulls', {
          state: 'open',
          base: source.branch,
        })) {
          if (
            isDraft(source, pull) &&
            (await hasDraftFiles(connection, source, pull.number))
          ) {
            drafts.push(pullView(pull));
          }
        }
        return drafts;
      }),

    pushDraft: (source, input) =>
      translateMissing(async () =>
        pushDraft(await connect(source, 'write'), source, input),
      ),

    readyDraft: (source, number, revision) =>
      translateMissing(async () => {
        checkRevision(revision);
        const connection = await connect(source, 'write');
        const pull = await getDraft(connection, source, number);
        if (
          pull.head.sha !== revision ||
          (await connection.head(pull.head.ref)) !== revision
        ) {
          throw new ConflictError('The draft revision changed');
        }
        if (!pull.node_id)
          throw new Error('GitHub did not return a pull request node ID');
        const result = await connection.graphql<{
          markPullRequestReadyForReview?: {
            pullRequest?: { isDraft: boolean; headRefOid: string };
          };
        }>(
          `mutation ReadyDraft($id: ID!) {
            markPullRequestReadyForReview(input: { pullRequestId: $id }) {
              pullRequest { isDraft headRefOid }
            }
          }`,
          { id: pull.node_id },
        );
        const updated = result.data?.markPullRequestReadyForReview?.pullRequest;
        if (result.errors?.length || updated?.isDraft !== false) {
          throw new ConflictError(
            'GitHub could not mark the draft ready for review',
          );
        }
        if (updated.headRefOid !== revision) {
          throw new ConflictError(
            'The draft revision changed while marking it ready',
          );
        }
        return pullView({ ...pull, draft: false });
      }),
  };

  function isDraft(source: Source, pull: GithubPull) {
    return (
      pull.state === 'open' &&
      pull.draft === true &&
      pull.base?.ref === source.branch &&
      /^capy-specs\/[\w-]+$/u.test(pull.head.ref) &&
      pull.head.repo?.full_name.toLowerCase() === source.repo.toLowerCase()
    );
  }

  async function hasDraftFiles(
    connection: Connection,
    source: Source,
    number: number,
  ) {
    const prefix = source.directory ? `${source.directory}/` : '';
    const inScope = (path: string | undefined) =>
      path?.startsWith(prefix) && /\.md$/i.test(path);
    for await (const file of connection.pages<{
      filename: string;
      previous_filename?: string;
    }>(`/pulls/${number}/files`)) {
      if (inScope(file.filename) || inScope(file.previous_filename))
        return true;
    }
    return false;
  }

  async function getDraft(
    connection: Connection,
    source: Source,
    number: number,
  ) {
    if (!Number.isSafeInteger(number) || number < 1) {
      throw new InputError('Expected a pull request number');
    }
    const pull = await connection.request<GithubPull>(`/pulls/${number}`);
    if (
      !isDraft(source, pull) ||
      !(await hasDraftFiles(connection, source, number))
    ) {
      throw new ConflictError(
        'The pull request is no longer an editable Capy Specs draft',
      );
    }
    return pull;
  }

  async function pushDraft(
    connection: Connection,
    source: Source,
    input: DraftPush,
  ) {
    const { owner, request, pages, head, getCommit } = connection;
    checkRevision(input.revision);
    if (
      !input.requestId.trim() ||
      !input.title.trim() ||
      !/^user:[\w.-]+\/[\w.-]+$/u.test(input.actor) ||
      /[\r\n]/u.test(input.title)
    ) {
      throw new InputError(
        'Expected a request ID, a single-line title, and a Backstage identity',
      );
    }
    const files = input.files
      .map(file => ({
        path: markdownPath(source, file.path),
        content: file.content,
        restore: file.restore === true,
      }))
      .sort(
        (a, b) =>
          a.path.localeCompare(b.path, 'en') ||
          (a.path < b.path ? -1 : Number(a.path !== b.path)),
      );
    if (
      !files.length ||
      new Set(files.map(file => file.path)).size !== files.length
    ) {
      throw new InputError(
        'Expected at least one Markdown file and no duplicate paths',
      );
    }
    const pull =
      input.number === undefined
        ? undefined
        : await getDraft(connection, source, input.number);
    const digest = (value: string) =>
      createHash('sha256').update(value).digest('hex');
    const branch =
      pull?.head.ref ?? `capy-specs/draft-${digest(input.requestId)}`;
    const fingerprint = digest(
      JSON.stringify([
        source.branch,
        source.directory,
        branch,
        input.requestId,
        input.revision,
        input.title,
        input.actor,
        files,
      ]),
    );
    const marker = `Capy-Specs-Request: ${fingerprint}`;
    const message = `${input.title}\n\nBackstage-User: ${input.actor}\n${marker}`;
    const body = `Proposed in Backstage by \`${input.actor}\`.\n\n<!-- ${marker} -->`;
    const conflict = () =>
      new ConflictError(
        'The draft revision changed or this request ID was already used',
      );
    const refBranch = branch.split('/').map(encodeURIComponent).join('/');

    async function priorPull() {
      for await (const existing of pages<GithubPull>('/pulls', {
        state: 'all',
        head: `${owner}:${branch}`,
      })) {
        if (
          existing.head.ref === branch &&
          existing.head.repo?.full_name.toLowerCase() ===
            source.repo.toLowerCase()
        ) {
          if (existing.body !== body || !isDraft(source, existing))
            throw conflict();
          return existing;
        }
      }
      return undefined;
    }

    async function writtenByRequest(revision: string) {
      const staged = await getCommit(revision);
      return (
        staged.message === message &&
        staged.parents?.length === 1 &&
        staged.parents[0].sha === input.revision
      );
    }

    // A previous attempt can leave a completed branch without its PR.
    const prior = pull ? undefined : await priorPull();
    let revision = await head(branch);
    if (revision && revision !== input.revision) {
      if (!(await writtenByRequest(revision))) throw conflict();
    } else {
      if (
        prior ||
        (pull && (revision !== input.revision || pull.head.sha !== revision))
      ) {
        throw conflict();
      }
      if (
        !pull &&
        (revision ||
          (await connection.baseHead(source.branch)) !== input.revision)
      ) {
        throw conflict();
      }
      const parent = await getCommit(input.revision);
      const entries = await Promise.all(
        files.map(async file => {
          if (!file.restore)
            return getFile(connection, parent.tree.sha, file.path);
          const parts = file.path.split('/');
          const name = parts.pop()!;
          const directory = parts.length
            ? await connection.locate(parent.tree.sha, parts.join('/'))
            : { type: 'tree', sha: parent.tree.sha };
          if (directory?.type !== 'tree') {
            throw new ConflictError(
              'The directory for the restored Markdown file is missing',
            );
          }
          if (
            (await connection.getTree(directory.sha)).some(
              entry => entry.path === name,
            )
          ) {
            throw new ConflictError(
              'The Markdown path to restore already exists',
            );
          }
          return { mode: '100644', sha: undefined };
        }),
      );
      const updates = await Promise.all(
        files.map(async (file, index) => {
          const blob = await request<{ sha: string }>('/git/blobs', {
            content: Buffer.from(file.content, 'utf8').toString('base64'),
            encoding: 'base64',
          });
          return {
            path: file.path,
            mode: entries[index].mode,
            type: 'blob',
            sha: blob.sha,
          };
        }),
      );
      if (updates.every((entry, index) => entry.sha === entries[index].sha)) {
        throw new InputError('The draft push has no changes');
      }
      const tree = await request<{ sha: string }>('/git/trees', {
        base_tree: parent.tree.sha,
        tree: updates,
      });
      const commit = await request<{ sha: string }>('/git/commits', {
        message,
        tree: tree.sha,
        parents: [input.revision],
      });

      try {
        if (pull) {
          const current = await getDraft(connection, source, pull.number);
          if (
            current.head.ref !== branch ||
            current.head.sha !== input.revision ||
            (await head(branch)) !== input.revision
          )
            throw conflict();
          await request(
            `/git/refs/heads/${refBranch}`,
            {
              sha: commit.sha,
              force: false,
            },
            'PATCH',
          );
        } else {
          if ((await connection.baseHead(source.branch)) !== input.revision)
            throw conflict();
          await request('/git/refs', {
            ref: `refs/heads/${branch}`,
            sha: commit.sha,
          });
        }
        revision = commit.sha;
      } catch (error) {
        if (
          !(error instanceof ConflictError) &&
          (!(error instanceof GithubError) ||
            ![404, 409, 422].includes(error.status))
        ) {
          throw error;
        }
        revision = await head(branch);
        if (!revision || !(await writtenByRequest(revision))) throw conflict();
      }
    }

    if (pull)
      return pullView({ ...pull, head: { ...pull.head, sha: revision } });
    if (prior) return pullView(prior);

    try {
      const created = await request<GithubPull>('/pulls', {
        title: input.title,
        base: source.branch,
        head: branch,
        body,
        draft: true,
      });
      return pullView(created);
    } catch (error) {
      if (!(error instanceof GithubError) || ![409, 422].includes(error.status))
        throw error;
      const concurrent = await priorPull();
      if (concurrent) return pullView(concurrent);
      throw error;
    }
  }

  async function propose(
    connection: Connection,
    source: Source,
    path: string,
    proposal: Proposal & { actor: string },
  ) {
    const { owner, request, pages, head, getCommit, baseHead } = connection;
    const digest = (value: string) =>
      createHash('sha256').update(value).digest('hex');
    const branch = `capy-specs/${digest(proposal.requestId)}`;
    const fingerprint = digest(
      JSON.stringify([
        source.branch,
        path,
        proposal.revision,
        proposal.title,
        proposal.content,
      ]),
    );
    const marker = `Capy-Specs-Request: ${fingerprint}`;
    if (
      !/^user:[\w.-]+\/[\w.-]+$/u.test(proposal.actor) ||
      /[\r\n]/u.test(proposal.title)
    ) {
      throw new InputError(
        'Invalid Backstage identity or multiline proposal title',
      );
    }
    const body = `Proposed in Backstage by \`${proposal.actor}\`.\n\n<!-- ${marker} -->`;
    const message = `${proposal.title}\n\nBackstage-User: ${proposal.actor}\n${marker}`;
    const conflict = () =>
      new ConflictError(
        'This request ID already belongs to a different proposal or its branch has changed',
      );

    async function existing() {
      for await (const pull of pages<GithubPull>('/pulls', {
        state: 'all',
        head: `${owner}:${branch}`,
      })) {
        if (
          pull.head.ref !== branch ||
          pull.head.repo?.full_name.toLowerCase() !== source.repo.toLowerCase()
        ) {
          continue;
        }
        if (pull.body !== body) throw conflict();
        return pullView(pull);
      }
      return undefined;
    }

    const prior = await existing();
    if (prior) return prior;

    let staged = await head(branch);
    if (!staged) {
      const current = await baseHead(source.branch);
      const currentCommit = await getCommit(current);
      const originalCommit = await getCommit(proposal.revision);
      const original = await getFile(connection, originalCommit.tree.sha, path);
      const currentFile = await connection.locate(currentCommit.tree.sha, path);
      if (
        !currentFile ||
        !regularFile(currentFile) ||
        currentFile.sha !== original.sha ||
        currentFile.mode !== original.mode
      ) {
        throw new ConflictError('The Markdown file changed since it was read');
      }
      const blob = await request<{ sha: string }>('/git/blobs', {
        content: Buffer.from(proposal.content, 'utf8').toString('base64'),
        encoding: 'base64',
      });
      if (blob.sha === original.sha)
        throw new InputError('The proposal has no changes');
      const tree = await request<{ sha: string }>('/git/trees', {
        base_tree: currentCommit.tree.sha,
        tree: [{ path, mode: currentFile.mode, type: 'blob', sha: blob.sha }],
      });
      const commit = await request<{ sha: string }>('/git/commits', {
        message,
        tree: tree.sha,
        parents: [current],
      });
      // A ref is created once, pointing at a complete commit. Concurrent
      // callers never reset it or leave a branch pointing at the base.
      try {
        await request('/git/refs', {
          ref: `refs/heads/${branch}`,
          sha: commit.sha,
        });
        staged = commit.sha;
      } catch (error) {
        if (
          !(error instanceof GithubError) ||
          ![409, 422].includes(error.status)
        )
          throw error;
        staged = await head(branch);
        if (!staged) throw error;
      }
    }

    if ((await getCommit(staged)).message !== message) throw conflict();

    // A previous attempt can leave a completed branch without its PR.
    // Recheck the base file before opening it, including on such retries.
    const latest = await getCommit(await baseHead(source.branch));
    const original = await getCommit(proposal.revision);
    const [latestFile, originalFile] = await Promise.all([
      connection.locate(latest.tree.sha, path),
      getFile(connection, original.tree.sha, path),
    ]);
    if (
      !latestFile ||
      latestFile.sha !== originalFile.sha ||
      latestFile.mode !== originalFile.mode
    ) {
      const concurrent = await existing();
      if (concurrent) return concurrent;
      throw new ConflictError('The Markdown file changed since it was read');
    }

    try {
      return pullView(
        await request<GithubPull>('/pulls', {
          title: proposal.title,
          base: source.branch,
          head: branch,
          body,
        }),
      );
    } catch (error) {
      if (!(error instanceof GithubError) || ![409, 422].includes(error.status))
        throw error;
      const concurrent = await existing();
      if (concurrent) return concurrent;
      throw error;
    }
  }
}
