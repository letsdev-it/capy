import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const commitId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

/**
 * One persistent sandbox per Capy, i.e. per assignment, in the runner's
 * work area: `<workDir>/<capyId>`. A review is pinned to the published commit.
 */
export type DevBranches = { baseBranch: string; branch: string };

/**
 * `env`: GitHub credentials of the execution for clone and fetch; added
 * to the runner's environment for these Git processes only.
 * `access: 'read'`: the checkout is made anew for every order.
 */
export async function prepareSandbox(
  root: string,
  id: string,
  repo?: string,
  revision?: string,
  dev?: DevBranches,
  env?: Record<string, string>,
  access?: 'read',
) {
  const git = (args: string[], cwd?: string) =>
    run('git', args, { ...(cwd ? { cwd } : {}), ...(env ? { env: { ...process.env, ...env } } : {}) });
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(id)) {
    throw new Error('Invalid sandbox ID');
  }
  if (revision !== undefined && (!repo || !commitId.test(revision))) {
    throw new Error('A review requires a repository and a full commit SHA');
  }
  if (access === 'read' && (dev || !revision)) throw new Error('Reading requires a commit and no DEV branches');
  if (dev) {
    if (!repo || revision || dev.baseBranch === dev.branch) throw new Error('Invalid DEV branches');
    for (const branch of [dev.baseBranch, dev.branch]) {
      if (branch.startsWith('-')) throw new Error('Invalid branch');
      await git(['check-ref-format', '--branch', branch]);
    }
  }
  const dir = join(root, id);
  if (!existsSync(dir)) {
    mkdirSync(root, { recursive: true });
    if (repo) {
      const staging = mkdtempSync(join(root, '.clone-'));
      const clone = join(staging, 'repo');
      try {
        await git(['clone', '--quiet', ...(dev ? ['--branch', dev.baseBranch] : []), '--', repo, clone]);
        if (dev) {
          const { stdout } = await git(['ls-remote', '--heads', 'origin', `refs/heads/${dev.branch}`], clone);
          if (stdout) throw new Error('DEV branch already exists on origin');
          await git(['checkout', '--quiet', '-b', dev.branch, `refs/remotes/origin/${dev.baseBranch}`], clone);
        }
        renameSync(clone, dir);
      } finally {
        rmSync(staging, { recursive: true, force: true });
      }
    } else {
      mkdirSync(dir);
      await git(['init', '--quiet'], dir);
    }
  } else {
    if (!existsSync(join(dir, '.git'))) throw new Error('Incomplete sandbox');
    if (dev) {
      const { stdout } = await git(['branch', '--show-current'], dir);
      if (stdout.trim() !== dev.branch) throw new Error('Unexpected DEV branch in existing sandbox');
    }
    if (access === 'read') {
      // Nothing a Capy leaves in a checkout it only reads is anybody's work.
      await git(['reset', '--quiet', '--hard'], dir);
      await git(['clean', '--quiet', '-ffd'], dir);
    } else if (revision) {
      const { stdout } = await git(['status', '--porcelain'], dir);
      if (stdout) throw new Error('Cannot switch review revision with local changes');
    }
  }
  if (revision) {
    const sha = revision.toLowerCase();
    // Fetch the precise MR head, never substitute the current default branch.
    await git(['fetch', '--quiet', '--no-tags', 'origin', sha], dir);
    await git(['checkout', '--quiet', '--detach', sha], dir);
    const { stdout } = await git(['rev-parse', 'HEAD'], dir);
    if (stdout.trim() !== sha) throw new Error('Unexpected review revision');
  }
  return dir;
}
