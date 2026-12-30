import { z } from 'zod/v3';
import type { Config } from '@backstage/config';
import type { GithubPermissions } from '@letsdev-it/capy-node';
import type { RunnerProtocol } from '@letsdev-it/capy-ranch-core';
import { GithubAppError, GithubApps, ROLE_PERMISSIONS } from './githubApps';

const id = z.string().min(1).max(200);

/** Runner → centrala: a token for the current execution of one assignment. */
export const githubTokenRequestSchema = z.object({
  type: z.literal('github.token'),
  requestId: id,
  assignmentId: id,
  executionId: id,
  /** Absent while the sandbox is prepared, before the first report with a capyId. */
  capyId: id.optional(),
});
export type GithubTokenRequest = z.infer<typeof githubTokenRequestSchema>;

export type GithubTokenResult =
  | {
      type: 'github.token.result';
      requestId: string;
      ok: true;
      token: string;
      expiresAt: string;
      role: 'developer' | 'reviewer';
      repo: string;
    }
  | {
      type: 'github.token.result';
      requestId: string;
      ok: false;
      error: string;
    };

/**
 * Which backend identity a runner must authenticate with to act as a host:
 * `capy.runners: [{ host, subject }]`, where `subject` is the subject of the
 * host's own `backend.auth.externalAccess` static token. Without a binding a
 * host may still report, but never receives GitHub credentials.
 */
export function readRunnerSubjects(config: Config) {
  const bindings = new Map<string, string>();
  for (const runner of config.getOptionalConfigArray('capy.runners') ?? []) {
    const host = runner.getString('host');
    const subject = runner.getString('subject');
    if (bindings.has(host)) {
      throw new Error(`capy.runners lists host ${host} more than once`);
    }
    bindings.set(host, subject);
  }
  const subjects = [...bindings.values()];
  if (new Set(subjects).size !== subjects.length) {
    throw new Error('capy.runners: one subject may be bound to only one host');
  }
  return bindings;
}

class Denied extends Error {}

const readOnly = (permissions: GithubPermissions): GithubPermissions =>
  Object.fromEntries(Object.keys(permissions).map(name => [name, 'read']));

/**
 * Issues a token only when the connection's identity is bound to this host
 * and Core allows it: the assignment is active in a herd of this host, the
 * execution is the one Core currently wants that host to run, and the Capy is
 * the assignment's. The role and repository come from the board, never from
 * the request.
 */
export async function issueRunnerToken(
  options: {
    host: string;
    /** Subject of the credentials the WebSocket was opened with. */
    subject: string | undefined;
    request: GithubTokenRequest;
  },
  deps: {
    board: Pick<RunnerProtocol, 'mayIssueToken'>;
    apps: GithubApps;
    runnerSubjects: Map<string, string>;
  },
): Promise<GithubTokenResult> {
  const { host, subject, request } = options;
  const base = {
    type: 'github.token.result' as const,
    requestId: request.requestId,
  };
  try {
    const bound = deps.runnerSubjects.get(host);
    if (!bound || !subject || bound !== subject) {
      throw new Denied(`Host ${host} is not bound to this runner identity`);
    }
    // Core decides whether a Capy of the board may get a token;
    // this host only checks the identity and mints the token.
    const decision = await deps.board.mayIssueToken(host, {
      assignmentId: request.assignmentId,
      capyId: request.capyId,
      executionId: request.executionId,
    });
    if (!decision.ok) throw new Denied(decision.reason);
    const token = await deps.apps.token(
      decision.role,
      decision.repo,
      decision.readOnly
        ? readOnly(ROLE_PERMISSIONS[decision.role])
        : ROLE_PERMISSIONS[decision.role],
    );
    return {
      ...base,
      ok: true,
      token: token.token,
      expiresAt: token.expiresAt,
      role: decision.role,
      repo: token.repo,
    };
  } catch (error) {
    const message =
      error instanceof Denied || error instanceof GithubAppError
        ? error.message
        : 'GitHub token could not be issued';
    return { ...base, ok: false, error: message };
  }
}
