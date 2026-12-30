#!/usr/bin/env node
import { copyFileSync, chmodSync, mkdirSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const args = process.argv.slice(2);
if (args[0] === 'host') {
  const { hostCommand, hostHelp } = await import('../dist/herds.js');
  try {
    if (args.length === 1 || args.includes('--help') || args.includes('-h'))
      console.log(hostHelp);
    else await hostCommand(args.slice(1));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
} else if (args[0] === 'herd' || args[0] === 'herds') {
  const { herdCommand, herdHelp } = await import('../dist/herds.js');
  try {
    if (args.length === 1 || args.includes('--help') || args.includes('-h'))
      console.log(herdHelp);
    else await herdCommand(args.slice(1));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
} else if (args.includes('--help') || args.includes('-h')) {
  console.log(`Usage: capy-runner [--config PATH]
       capy-runner herd --help
       capy-runner host --help
       capy-runner init [--config PATH] [--template]

Initialize a configuration file or start the runner.
Default configuration is $CAPY_HOME/capy.conf or ~/.capy/capy.conf.`);
} else if (args[0] === 'init') {
  const { values } = parseArgs({
    args: args.slice(1),
    options: { config: { type: 'string' }, template: { type: 'boolean' } },
  });
  const path = resolve(
    values.config ??
      join(process.env.CAPY_HOME || join(homedir(), '.capy'), 'capy.conf'),
  );
  try {
    if (!values.template && process.stdin.isTTY && process.stdout.isTTY) {
      const { initialize } = await import('../dist/init.js');
      if (await initialize(path)) {
        process.argv = [...process.argv.slice(0, 2), '--config', path];
        await import('../dist/main.js');
      }
    } else {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      copyFileSync(
        fileURLToPath(new URL('../capy.example.conf', import.meta.url)),
        path,
        constants.COPYFILE_EXCL,
      );
      chmodSync(path, 0o600);
      console.log(`Created ${path}. Edit it before starting the runner.`);
    }
  } catch (error) {
    console.error(`Could not initialize ${path}: ${error.message}`);
    process.exitCode = 1;
  }
} else {
  await import('../dist/main.js');
}
