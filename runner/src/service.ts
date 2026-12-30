import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const label = 'it.letsdev.capy-runner';
const unit = 'capy-runner.service';

type ServiceInputs = {
  node: string;
  main: string;
  config: string;
  path: string;
};

function checked(value: string): string {
  if (/[\u0000-\u001f\u007f]/.test(value))
    throw new Error('Service values must not contain control characters');
  return value;
}

function xml(value: string): string {
  return checked(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function systemdQuote(value: string, expandVariables = false): string {
  let escaped = checked(value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/%/g, '%%');
  if (expandVariables) escaped = escaped.replace(/\$/g, '$$$$');
  return `"${escaped}"`;
}

/** Build a user LaunchAgent without writing files or starting processes. */
export function buildLaunchAgent(input: ServiceInputs): string {
  const args = [input.node, input.main, '--config', input.config]
    .map(arg => `    <string>${xml(arg)}</string>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xml(input.path)}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict>
</plist>
`;
}

/** Build a user systemd unit without writing files or starting processes. */
export function buildSystemdUnit(input: ServiceInputs): string {
  const args = [input.node, input.main, '--config', input.config]
    .map(arg => systemdQuote(arg, true))
    .join(' ');
  return `[Unit]
Description=Capy Runner

[Service]
Type=simple
ExecStart=${args}
Environment=${systemdQuote(`PATH=${input.path}`)}
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`;
}

function servicePath(): string {
  const entries = [
    dirname(process.execPath),
    ...(process.env.PATH ?? '').split(delimiter),
    join(homedir(), '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ];
  return [
    ...new Set(
      entries.filter(
        entry => isAbsolute(entry) && !/[\u0000-\u001f\u007f]/.test(entry),
      ),
    ),
  ].join(':');
}

/** Install and start the current globally installed runner as a user service. */
export function installService(configPath: string): void {
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    throw new Error('User services are supported only on macOS and Linux');
  }
  const main = realpathSync(
    fileURLToPath(new URL('./main.js', import.meta.url)),
  );
  // npm exec/npx caches and project-local node_modules are not persistent installations.
  if (
    !/\/lib\/node_modules\/@letsdev-it\/capy-runner\/dist\/main\.js$/.test(
      main,
    ) ||
    /\/(?:_npx|\.npm\/_npx)\//.test(main)
  ) {
    throw new Error(
      'Install @letsdev-it/capy-runner globally before installing a service',
    );
  }
  const config = resolve(configPath);
  if (!existsSync(config))
    throw new Error(`Configuration does not exist: ${config}`);
  const input = { node: process.execPath, main, config, path: servicePath() };
  const mac = process.platform === 'darwin';
  const directory = mac
    ? join(homedir(), 'Library', 'LaunchAgents')
    : join(
        process.env.XDG_CONFIG_HOME && isAbsolute(process.env.XDG_CONFIG_HOME)
          ? process.env.XDG_CONFIG_HOME
          : join(homedir(), '.config'),
        'systemd',
        'user',
      );
  const destination = join(directory, mac ? `${label}.plist` : unit);
  const contents = mac ? buildLaunchAgent(input) : buildSystemdUnit(input);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Exclusive creation protects any existing service definition.
  writeFileSync(destination, contents, { flag: 'wx', mode: 0o600 });
  try {
    if (mac) {
      execFileSync(
        'launchctl',
        ['bootstrap', `gui/${userInfo().uid}`, destination],
        { stdio: 'inherit' },
      );
    } else {
      execFileSync('systemctl', ['--user', 'daemon-reload'], {
        stdio: 'inherit',
      });
      execFileSync('systemctl', ['--user', 'enable', '--now', unit], {
        stdio: 'inherit',
      });
    }
  } catch (error) {
    throw new Error(
      `Service definition preserved at ${destination}; activation failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
