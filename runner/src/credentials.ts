import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunnerConfig } from './config.ts';

const registrationEnv = 'CAPY_REGISTRATION_TOKEN';
const legacyEnv = 'CAPY_RUNNER_TOKEN';

export async function resolveCredential(config: RunnerConfig, env = process.env, prompt?: () => Promise<string>): Promise<string> {
  const host = config.host.name;
  const url = config.backstage.url.replace(/\/$/, '');
  const path = join(config.dataDir, `credential-${host}.json`);
  let registrationToken = env[registrationEnv];

  // An explicit token also permits replacing a revoked credential.
  if (!registrationToken) {
    try {
      const contents = readFileSync(path, 'utf8');
      let saved: { host?: unknown; url?: unknown; credential?: unknown };
      try {
        saved = JSON.parse(contents);
      } catch {
        throw new Error('saved runner credential is invalid; enroll again');
      }
      if (saved?.host !== host || saved.url !== url || typeof saved.credential !== 'string' || !saved.credential.startsWith('capy_host_')) {
        throw new Error('saved runner credential does not match the host or Backstage URL; enroll again');
      }
      chmodSync(path, 0o600);
      return saved.credential;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    const legacyToken = env[config.backstage.tokenEnv];
    if (legacyToken) return legacyToken;
    if (!prompt) throw new Error(`Start the runner in a terminal or set $${registrationEnv} for unattended enrollment`);
    registrationToken = (await prompt()).trim();
    if (!registrationToken) throw new Error('Registration token is required');
  }

  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  const response = await fetch(`${url}/api/capy/enrollment/exchange`, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: registrationToken, host }),
  });
  if (!response.ok) throw new Error(`runner enrollment rejected: HTTP ${response.status}`);
  const result = await response.json().catch(() => undefined) as { credential?: unknown } | undefined;
  if (typeof result?.credential !== 'string' || !result.credential.startsWith('capy_host_')) {
    throw new Error('centrala did not return a runner credential');
  }
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify({ host, url, credential: result.credential }), {
      mode: 0o600,
      flag: 'wx',
    });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
  return result.credential;
}

/** Keep enrollment and legacy tokens out of all spawned child processes. */
export function removeCredentialEnv(config: RunnerConfig, env = process.env) {
  delete env[registrationEnv];
  delete env[legacyEnv];
  delete env[config.backstage.tokenEnv];
}
