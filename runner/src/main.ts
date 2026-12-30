import { probeHost } from './capabilities.ts';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { OpenCodeAdapter } from './adapters/opencode.ts';
import { CentralaClient } from './centrala.ts';
import { loadConfig, registration } from './config.ts';
import { resolveCredential, removeCredentialEnv } from './credentials.ts';
import { githubEnv, prepareCredentialHelpers } from './github.ts';
import { Journal } from './journal.ts';
import { promptRegistrationToken } from './registrationPrompt.ts';
import { Redactor } from './redact.ts';
import { Runner } from './runner.ts';
import { prepareSandbox } from './sandbox.ts';
import { ExecutionTelemetry, TelemetryShipper } from './telemetry.ts';

// Default install: ~/.capy holds capy.conf with data/ and work/ next to it.
const { values } = parseArgs({
  options: { config: { type: 'string', default: join(process.env.CAPY_HOME || join(homedir(), '.capy'), 'capy.conf') } },
});
const config = loadConfig(values.config!);
const prompt = process.stdin.isTTY && process.stderr.isTTY ? promptRegistrationToken : undefined;
const token = await resolveCredential(config, process.env, prompt).catch(error => {
  console.error(error.message);
  process.exit(1);
});
removeCredentialEnv(config);
const log = (msg: string) => console.log(`${new Date().toISOString()} ${msg}`);

const journal = new Journal(config.dataDir);
journal.suspendRunning();
const redactor = new Redactor(process.env);
redactor.add(token);
const telemetry = new ExecutionTelemetry({ journal, log, redactor });
telemetry.recover();

// GitHub credentials per execution: helpers without secrets, tokens from the centrala.
const credentialHelpers = prepareCredentialHelpers(config.dataDir);

const herds = config.herds.map(herd => ({
  config: herd,
  adapter: new OpenCodeAdapter({
    model: herd.model,
    log: msg => log(`[${herd.name}] ${msg}`),
    usage: {
      load: session => journal.sessionUsage(session),
      save: (session, reported) => journal.saveSessionUsage(session, reported),
    },
  }),
}));
for (const herd of herds) await herd.adapter.start();
log(`host ${config.host.name}: ${herds.length} herd(s) started`);

let pending: NodeJS.Timeout | undefined;
let sending = false;
let sendAgain = false;
const sendHeartbeat = async () => {
  telemetry.touch();
  clearTimeout(pending);
  pending = undefined;
  if (sending) {
    sendAgain = true;
    return;
  }
  sending = true;
  try {
    do {
      sendAgain = false;
      centrala.send(await runner.heartbeatWithPending());
    } while (sendAgain);
  } finally {
    sending = false;
  }
};

const runner = new Runner({
  herds,
  journal,
  prepareSandbox: (capyId, repo, revision, existingSandbox, dev, env, access) => {
    // Without a token for this execution Git still must not use the runner account's login.
    const gitEnv = env ?? githubEnv(credentialHelpers, undefined);
    if (existingSandbox) {
      if (!existsSync(join(existingSandbox, '.git'))) throw new Error('Existing sandbox is missing or incomplete');
      return prepareSandbox(dirname(existingSandbox), basename(existingSandbox), repo, revision, dev, gitEnv, access);
    }
    return prepareSandbox(config.workDir, capyId, repo, revision, dev, gitEnv, access);
  },
  github: {
    requestToken: async request => {
      const issued = await centrala.requestGithubToken(request);
      redactor.add(issued.token);
      return issued;
    },
    env: (token, access) => githubEnv(credentialHelpers, token, access),
  },
  // State changes are reported right away, batched over a short window.
  onChange: () => (pending ??= setTimeout(sendHeartbeat, 300)),
  log,
  telemetry,
});

const centrala = new CentralaClient({
  url: config.backstage.url,
  token,
  host: config.host.name,
  registration: async () => {
    const detected = await probeHost(config.backstage.url,config.host.name,token,log);
    const payload = registration(config);
    return {...payload,host:{...payload.host,...detected}};
  },
  onDesired: desired => void runner.reconcile(desired),
  onSessionRequest: request => void runner.handleSession(request).then(result => centrala.send(result)),
  onTelemetry: event => {
    if (event.kind === 'ack') shipper.acknowledged(event.batchId);
    else if (event.kind === 'disconnected') shipper.disconnected();
    else {
      telemetry.setEnabled(event.enabled);
      if (event.enabled) shipper.connected();
      else shipper.disconnected();
    }
  },
  log,
});

// Observations wait in the journal and go out in batches.
const shipper = new TelemetryShipper({ journal, send: message => centrala.send(message) });
let shipping: NodeJS.Timeout | undefined;
telemetry.onRecord = () =>
  (shipping ??= setTimeout(() => {
    shipping = undefined;
    shipper.ship();
  }, 1000));

const timer = setInterval(sendHeartbeat, config.heartbeatSeconds * 1000);
const limits = setInterval(() => runner.checkLimits(), 5000);
const listening = runner.listen();
void centrala.run(sendHeartbeat);

const shutdown = async () => {
  log('stopping');
  clearInterval(timer);
  clearInterval(limits);
  centrala.stop();
  await Promise.all(herds.map(h => h.adapter.stop()));
  // What the adapters still had open is written to the journal and sent after the next start.
  await Promise.race([listening, new Promise(resolve => setTimeout(resolve, 2000))]);
  telemetry.touch();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
