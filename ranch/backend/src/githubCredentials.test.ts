import { ConfigReader } from '@backstage/config';
import type { TokenDecision } from '@letsdev-it/capy-ranch-core';
import type { GithubApps } from './githubApps';
import { issueRunnerToken, readRunnerSubjects } from './githubCredentials';

it('reads one subject per host', () => {
  expect(
    readRunnerSubjects(
      new ConfigReader({ capy: { runners: [{ host: 'h', subject: 's' }] } }),
    ),
  ).toEqual(new Map([['h', 's']]));
  expect(() =>
    readRunnerSubjects(
      new ConfigReader({
        capy: {
          runners: [
            { host: 'h1', subject: 's' },
            { host: 'h2', subject: 's' },
          ],
        },
      }),
    ),
  ).toThrow('only one host');
});

describe('board credentials', () => {
  const ask = async (
    decision: TokenDecision,
    subject: string | undefined = 'subject',
  ) => {
    const token = jest.fn(async () => ({
      token: 'secret',
      expiresAt: 'later',
      repo: 'o/r',
    }));
    const mayIssueToken = jest.fn(async () => decision);
    const result = await issueRunnerToken(
      {
        host: 'host',
        subject,
        request: {
          type: 'github.token',
          requestId: 'r',
          assignmentId: 'a',
          executionId: 'e',
          capyId: 'c',
        },
      },
      {
        board: { mayIssueToken },
        apps: { token } as unknown as GithubApps,
        runnerSubjects: new Map([['host', 'subject']]),
      },
    );
    return { result, token, mayIssueToken };
  };
  it('mints the token Core allows for the role and repository it names', async () => {
    const { result, token, mayIssueToken } = await ask({
      ok: true,
      role: 'reviewer',
      repo: 'o/r',
    });
    expect(result).toMatchObject({ ok: true, role: 'reviewer', repo: 'o/r' });
    expect(token).toHaveBeenCalledWith('reviewer', 'o/r', expect.any(Object));
    expect(mayIssueToken).toHaveBeenCalledWith('host', {
      assignmentId: 'a',
      capyId: 'c',
      executionId: 'e',
    });
  });
  it('gives an arbiter a token that can only read', async () => {
    const { result, token } = await ask({
      ok: true,
      role: 'reviewer',
      repo: 'o/r',
      readOnly: true,
    });
    expect(result).toMatchObject({ ok: true, role: 'reviewer' });
    expect(token).toHaveBeenCalledWith('reviewer', 'o/r', {
      contents: 'read',
      pull_requests: 'read',
    });
  });
  it('denies with the reason of Core and mints nothing', async () => {
    const { result, token } = await ask({
      ok: false,
      reason: 'The assignment is not active',
    });
    expect(result).toMatchObject({
      ok: false,
      error: 'The assignment is not active',
    });
    expect(token).not.toHaveBeenCalled();
  });
  it('still requires the runner identity bound to the host', async () => {
    const { result, token, mayIssueToken } = await ask(
      { ok: true, role: 'developer', repo: 'o/r' },
      'someone-else',
    );
    expect(result.ok).toBe(false);
    expect(token).not.toHaveBeenCalled();
    expect(mayIssueToken).not.toHaveBeenCalled();
  });
});
