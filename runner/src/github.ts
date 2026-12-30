import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * GitHub credentials of one execution. The centrala issues a short-lived
 * installation token for the assignment's App and repository; the runner keeps
 * it in memory only and hands it to the processes of that one session through
 * their environment (GH_TOKEN for gh, a credential helper reading GH_TOKEN for
 * Git over HTTPS). It is never written to a URL, Git config, the journal,
 * prompts or logs.
 *
 * Limit (POC): processes running under the same OS account can still read the
 * environment of other processes (`ps eww`) and the files of other sandboxes.
 * Separate accounts per runner are planned later.
 */

export type GithubToken = { token: string; expiresAt: string; role: 'developer' | 'reviewer'; repo: string };
export type GithubTokenRequest = { assignmentId: string; executionId: string; capyId?: string };
export type RequestGithubToken = (request: GithubTokenRequest) => Promise<GithubToken>;

/** The centrala refused the token: the execution or assignment is no longer valid. */
export class GithubTokenDenied extends Error {
  name = 'GithubTokenDenied';
}

/** Set instead of a real token, so that gh never falls back to the user's own login. */
export const NO_TOKEN = 'capy-no-github-token';

/** Renew this long before expiry; the centrala reissues tokens with less than 10 minutes left. */
const RENEW_BEFORE_MS = 9 * 60_000;

/**
 * Prepares `<dataDir>/github`: an empty gh config directory and a Git
 * credential helper that answers for github.com with GH_TOKEN from its own
 * environment. Neither contains a token.
 */
export function prepareCredentialHelpers(dataDir: string) {
  const dir = join(dataDir, 'github');
  const ghConfig = join(dir, 'gh-config');
  mkdirSync(ghConfig, { recursive: true, mode: 0o700 });
  const helper = join(dir, 'git-credential-capy');
  writeFileSync(
    helper,
    `#!/bin/sh
# Capy: answers Git with the session's GH_TOKEN for github.com only.
[ "$1" = get ] || exit 0
host=
while IFS= read -r line && [ -n "$line" ]; do
  case "$line" in host=*) host="\${line#host=}" ;; esac
done
[ "$host" = github.com ] || exit 0
[ -n "$GH_TOKEN" ] && [ "$GH_TOKEN" != ${NO_TOKEN} ] || exit 0
printf 'username=x-access-token\\npassword=%s\\n' "$GH_TOKEN"
`,
    { mode: 0o700 },
  );
  chmodSync(helper, 0o700);
  return { ghConfig, helper };
}

export type CredentialHelpers = ReturnType<typeof prepareCredentialHelpers>;

/**
 * Environment for gh and Git of one session. Git ignores the system config
 * (osxkeychain) and resets every credential helper of the user's own config,
 * also the github.com-specific ones; gh reads an empty config directory and
 * always has GH_TOKEN, so it never uses the user's keyring login.
 */
export function githubEnv(helpers: CredentialHelpers, token: string | undefined, access?: 'read'): Record<string, string> {
  const config: Array<[string, string]> = [
    ['credential.helper', ''],
    ['credential.https://github.com.helper', ''],
    ['credential.https://github.com.helper', helpers.helper],
    ['credential.useHttpPath', 'false'],
    // The token cannot push. This also stops a push that would not use it.
    ...(access === 'read' ? [['remote.origin.pushurl', 'read-only://']] as Array<[string, string]> : []),
  ];
  return {
    ...(access === 'read' ? { GIT_SSH_COMMAND: 'false' } : {}),
    GH_TOKEN: token ?? NO_TOKEN,
    GH_CONFIG_DIR: helpers.ghConfig,
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: String(config.length),
    ...Object.fromEntries(
      config.flatMap(([key, value], i) => [
        [`GIT_CONFIG_KEY_${i}`, key],
        [`GIT_CONFIG_VALUE_${i}`, value],
      ]),
    ),
  };
}

/** Whether an assignment acts on GitHub with an App identity. */
export function needsGithub(task: { repo?: string; role: string; dev?: unknown; access?: 'read' } | undefined) {
  if (!task?.repo || !/^https:\/\/github\.com\//i.test(task.repo)) return false;
  if (task.access === 'read') return true;
  const role = task.role.toLowerCase();
  return (role === 'developer' && !!task.dev) || ['reviewer', 'rev', 'arbiter'].includes(role);
}

/**
 * Keeps one execution's token fresh and stops when the execution ends. Each
 * renewal asks the centrala again, which checks that the execution is still
 * current; a refusal ends the renewals and clears the token from the session.
 */
export class TokenLease {
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private expiresAt = 0;

  private readonly options: {
    request: RequestGithubToken;
    tokenRequest: GithubTokenRequest;
    apply: (token: string | undefined) => Promise<void>;
    log: (msg: string) => void;
    now?: () => number;
  };

  constructor(options: TokenLease['options']) {
    this.options = options;
  }

  /** Gets the first token and applies it; throws if the centrala refuses. */
  async start() {
    const token = await this.options.request(this.options.tokenRequest);
    await this.options.apply(token.token);
    this.schedule(token.expiresAt);
    return token;
  }

  /** Clears the token from the session; no more renewals. */
  async stop() {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.timer);
    await this.options.apply(undefined).catch(error => this.options.log(`clearing GitHub token failed: ${error}`));
  }

  private schedule(expiresAt: string) {
    if (this.stopped) return;
    this.expiresAt = Date.parse(expiresAt);
    const now = this.options.now?.() ?? Date.now();
    this.retryIn(Math.max(30_000, this.expiresAt - RENEW_BEFORE_MS - now));
  }

  private retryIn(delay: number) {
    this.timer = setTimeout(() => void this.renew(), delay);
    this.timer.unref?.();
  }

  private async renew() {
    if (this.stopped) return;
    const { executionId } = this.options.tokenRequest;
    try {
      const token = await this.options.request(this.options.tokenRequest);
      if (this.stopped) return;
      await this.options.apply(token.token);
      this.schedule(token.expiresAt);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const now = this.options.now?.() ?? Date.now();
      // The centrala may be briefly unreachable; retry while the token lives.
      if (!(error instanceof GithubTokenDenied) && this.expiresAt - now > 2 * 60_000) {
        this.options.log(`GitHub token for ${executionId} not renewed yet: ${message}`);
        this.retryIn(60_000);
        return;
      }
      this.options.log(`GitHub token for ${executionId} not renewed: ${message}`);
      await this.stop();
    }
  }
}
