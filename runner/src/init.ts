import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { hostname, platform } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { executableOnPath } from './capabilities.ts';
import { stringify } from 'yaml';
import { loadConfig } from './config.ts';
import { resolveCredential } from './credentials.ts';
import { promptRegistrationToken } from './registrationPrompt.ts';
import { installService } from './service.ts';

type Ask = (label: string) => Promise<string>;
const validName = (s: string) =>
  s.length <= 63 && /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/i.test(s);
const positive = (s: string) =>
  /^[1-9]\d*$/.test(s) && Number.isSafeInteger(Number(s));

export function validBackend(s: string) {
  try {
    const url = new URL(s);
    return (
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    );
  } catch {
    return false;
  }
}

async function field(
  ask: Ask,
  label: string,
  fallback: string,
  valid: (s: string) => boolean,
) {
  for (;;) {
    const value =
      (
        await ask(label + (fallback ? ' [' + fallback + ']' : '') + ': ')
      ).trim() || fallback;
    if (valid(value)) return value;
    console.error('Invalid value. Please try again.');
  }
}
async function yes(ask: Ask, label: string) {
  return /^y/i.test(
    await field(ask, label + ' (y/n)', 'n', s => /^(y|yes|no|n)$/i.test(s)),
  );
}

async function manualTags(ask: Ask, target: string) {
  return [
    ...new Set(
      (await ask(target + ' tags (comma-separated, optional): '))
        .split(',')
        .map(s => s.trim())
        .filter(Boolean),
    ),
  ];
}

export async function collectConfig(ask: Ask) {
  const url = new URL(
    await field(
      ask,
      'Backstage backend URL (HTTPS or local HTTP)',
      'http://localhost:7007',
      validBackend,
    ),
  ).href.replace(/\/$/, '');
  const local = hostname().split('.')[0];
  const name = await field(
    ask,
    'Host name',
    validName(local) ? local : 'capy-host',
    validName,
  );
  const type = await field(
    ask,
    'Host type (workstation/server)',
    'workstation',
    s => ['workstation', 'server'].includes(s),
  );
  const hostTags = await manualTags(ask, 'Host');
  const herds: Array<{
    name: string;
    role: string;
    model: string;
    tool: string;
    tags: string[];
    maxCapies: number;
    maxConcurrency: number;
  }> = [];
  do {
    const role = await field(
      ask,
      'Role (developer, reviewer, arbiter or custom)',
      herds.length ? 'reviewer' : 'developer',
      validName,
    );
    const suggested =
      name.slice(0, 40).replace(/[-._]+$/, '') +
      '-' +
      role.slice(0, 16).replace(/[-._]+$/, '') +
      '-' +
      (herds.length + 1);
    const herd = await field(
      ask,
      'Unique herd name',
      suggested,
      s => validName(s) && !herds.some(h => h.name === s),
    );
    const model = await field(
      ask,
      'OpenCode model (provider/model)',
      herds[0]?.model ?? '',
      s => /^[^/\s]+\/\S+$/.test(s),
    );
    const maxCapies = Number(await field(ask, 'Maximum Capies', '3', positive));
    const maxConcurrency = Number(
      await field(
        ask,
        'Concurrent executions (1–' + maxCapies + ')',
        '1',
        s => positive(s) && Number(s) <= maxCapies,
      ),
    );
    herds.push({
      name: herd,
      role,
      model,
      tool: 'opencode',
      tags: await manualTags(ask, 'Herd'),
      maxCapies,
      maxConcurrency,
    });
  } while (await yes(ask, 'Add another herd?'));
  return {
    backstage: { url },
    host: { name, type, tags: hostTags },
    herds,
  };
}

export async function initialize(path: string) {
  if (existsSync(path))
    throw new Error('Configuration already exists at ' + path);
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const ask: Ask = label => terminal.question(label);
  terminal.on('SIGINT', () => terminal.close());
  let action = 'later';
  try {
    console.log('Capy Runner · Setup');
    for (const tool of ['git', 'opencode']) {
      if (!executableOnPath(tool))
        console.warn('Required to run jobs, missing from PATH: ' + tool);
    }
    const settings = await collectConfig(ask);
    console.log(stringify(settings));
    if (!(await yes(ask, 'Save to ' + path + '?'))) return false;
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, stringify(settings), { flag: 'wx', mode: 0o600 });
    console.log(
      'Configuration saved. You can start later with capy-runner --config ' +
        JSON.stringify(path),
    );
    const service =
      ['darwin', 'linux'].includes(platform()) &&
      fileURLToPath(import.meta.url).endsWith(
        '/lib/node_modules/@letsdev-it/capy-runner/dist/init.js',
      ) &&
      !fileURLToPath(import.meta.url).includes('/_npx/');
    const choices = service
      ? ['later', 'start', 'service']
      : ['later', 'start'];
    action = await field(
      ask,
      'Next step (' + choices.join('/') + ')',
      'later',
      s => choices.includes(s),
    );
    if (
      action === 'service' &&
      !(await yes(
        ask,
        'Install and start a persistent service for your user account?',
      ))
    )
      return false;
  } finally {
    terminal.close();
  }
  if (action === 'later') return false;
  console.log(
    'Get a registration token from Ranch → Settings → Hosts → Add host.',
  );
  if (action === 'service') {
    const config = loadConfig(path);
    await resolveCredential(
      config,
      { CAPY_REGISTRATION_TOKEN: process.env.CAPY_REGISTRATION_TOKEN },
      promptRegistrationToken,
    );
    installService(path);
    console.log('Capy Runner user service installed.');
    return false;
  }
  return true;
}
