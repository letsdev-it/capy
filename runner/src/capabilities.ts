import { accessSync, constants, statSync } from 'node:fs';
import { arch, platform } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

import { z } from 'zod';

export function executableOnPath(tool: string) {
  const extensions =
    platform() === 'win32'
      ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';')
      : [''];
  return (process.env.PATH ?? '')
    .split(delimiter)
    .filter(isAbsolute)
    .some(dir =>
      extensions.some(ext => {
        const file = join(dir, tool + ext);
        try {
          accessSync(file, constants.X_OK);
          return statSync(file).isFile();
        } catch {
          return false;
        }
      }),
    );
}

const identifier = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,62}$/);
const policy = z
  .object({
    checks: z
      .array(z.object({ name: identifier, command: identifier }).strict())
      .max(128)
      .refine(
        checks =>
          new Set(checks.map(check => check.name)).size === checks.length,
      ),
  })
  .strict();

/** Commands are executable basenames only. No shell, arguments, or code from the server. */
export async function probeHost(
  base: string,
  host: string,
  token: string,
  log: (msg: string) => void,
  request: typeof fetch = fetch,
  has = executableOnPath,
) {
  const os = platform();
  const gui = Boolean(
    process.env.DISPLAY ||
      process.env.WAYLAND_DISPLAY ||
      (!process.env.SSH_CONNECTION && ['darwin', 'win32'].includes(os)),
  );
  const found = new Set<string>([os, arch()]);
  if (gui) found.add('gui');
  const path = token.startsWith('capy_host_')
    ? '/api/capy/enrollment'
    : '/api/capy';
  const response = await request(
    base.replace(/\/$/, '') +
      path +
      '/hosts/' +
      encodeURIComponent(host) +
      '/capability-checks',
    {
      headers: { authorization: 'Bearer ' + token },
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    },
  );
  if (response.status === 404) {
    log(
      'Capability checks unavailable on this backend. Reporting system only.',
    );
  } else {
    if (!response.ok)
      throw new Error('Capability checks failed: HTTP ' + response.status);
    const parsed = policy.safeParse(await response.json());
    if (!parsed.success) throw new Error('Invalid capability check list');
    for (const { name, command } of parsed.data.checks)
      if (has(command)) found.add(name);
  }
  return { os, gui, capabilities: [...found] };
}
