import { randomUUID } from 'node:crypto';
import {
  existsSync,
  openSync,
  closeSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { isSeq, parseDocument } from 'yaml';
import { loadConfig } from './config.ts';

export const herdHelp = `Usage: capy-runner herd <command> [--config PATH]
  list
  add NAME --role ROLE --model PROVIDER/MODEL [--tags TAG,...] [--max-capies N] [--max-concurrency N]
  edit NAME [--role ROLE] [--model PROVIDER/MODEL] [--tags TAG,...] [--max-capies N] [--max-concurrency N]
  enable NAME
  disable NAME
  tag NAME add|remove TAG
  remove NAME --yes`;

function positive(value: string) {
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error('Limits must be positive integers');
  }
  return Number(value);
}

function tags(value: string) {
  if (!value.trim()) return [];
  const result = value.split(',').map(tag => tag.trim());
  if (result.some(tag => !tag) || new Set(result).size !== result.length) {
    throw new Error('Tags must be nonempty and unique');
  }
  return result;
}

function changeTag(current: string[], action: string, tag: string) {
  const unique = [...new Set(current)];
  if (action === 'remove') return unique.filter(item => item !== tag);
  return unique.includes(tag) ? unique : [...unique, tag];
}

function assertUnused(dataDir: string, name: string) {
  const path = join(dataDir, 'journal.sqlite');
  if (!existsSync(path)) return;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const active = db
      .prepare(
        'SELECT 1 FROM capies WHERE herd = ? AND retired = 0 AND board = 1 LIMIT 1',
      )
      .get(name);
    if (active) throw new Error(`Herd ${name} has active Capies`);
  } finally {
    db.close();
  }
}

export async function herdCommand(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      role: { type: 'string' },
      model: { type: 'string' },
      tags: { type: 'string' },
      'max-capies': { type: 'string' },
      'max-concurrency': { type: 'string' },
      yes: { type: 'boolean' },
    },
  });
  const [command, name, action, tag, ...extra] = positionals;
  const allowed: Record<string, string[]> = {
    list: [],
    add: ['role', 'model', 'tags', 'max-capies', 'max-concurrency'],
    edit: ['role', 'model', 'tags', 'max-capies', 'max-concurrency'],
    enable: [],
    disable: [],
    tag: [],
    remove: ['yes'],
  };
  if (!command || !Object.hasOwn(allowed, command)) throw new Error(herdHelp);
  for (const key of Object.keys(values)) {
    if (key !== 'config' && !allowed[command].includes(key))
      throw new Error(`Unexpected option --${key}`);
  }
  if (
    extra.length ||
    (command === 'list' ? !!name : !name) ||
    (command === 'tag' ? !action || !tag : !!action || !!tag)
  )
    throw new Error(herdHelp);
  if (command === 'remove' && !values.yes)
    throw new Error('Removal requires --yes');
  if (command === 'add' && (!values.role || !values.model))
    throw new Error('Adding a herd requires --role and --model');
  if (command === 'edit' && !Object.keys(values).some(key => key !== 'config'))
    throw new Error('No changes specified');
  if (
    command === 'tag' &&
    (!['add', 'remove'].includes(action!) ||
      !tag?.trim() ||
      tag.includes(',') ||
      tag !== tag.trim())
  )
    throw new Error(herdHelp);

  const path = resolve(
    values.config ??
      join(process.env.CAPY_HOME || join(homedir(), '.capy'), 'capy.conf'),
  );
  if (command === 'list') {
    const config = loadConfig(path);
    console.log(
      'NAME\tLOCAL\tROLE\tMODEL\tCAPIES\tCONCURRENCY\tOWN TAGS\tHOST TAGS',
    );
    for (const herd of config.herds) {
      console.log(
        `${herd.name}\t${herd.enabled === false ? 'disabled' : 'enabled'}\t${
          herd.role
        }\t${herd.model}\t${herd.maxCapies}\t${
          herd.maxConcurrency
        }\t${herd.tags.join(',')}\t${(config.host.tags ?? [])
          .filter(tag => !herd.tags.includes(tag))
          .join(',')}`,
      );
    }
    return;
  }

  updateConfig(path, (doc, config) => {
    const sequence = doc.get('herds', true);
    if (!isSeq(sequence))
      throw new Error('Expected herds to be a YAML sequence');
    const index = config.herds.findIndex(herd => herd.name === name);
    if (command === 'add' && index !== -1)
      throw new Error(`Herd ${name} already exists`);
    if (command !== 'add' && index === -1)
      throw new Error(`Unknown herd: ${name}`);
    const herd = config.herds[index];
    if (
      command === 'remove' ||
      (command === 'edit' &&
        ((values.role !== undefined && values.role !== herd.role) ||
          (values.model !== undefined && values.model !== herd.model)))
    ) {
      assertUnused(config.dataDir, name!);
    }
    if (command === 'add') {
      sequence.add(
        doc.createNode({
          name,
          tool: 'opencode',
          role: values.role,
          model: values.model,
          tags: values.tags === undefined ? [] : tags(values.tags),
          maxCapies:
            values['max-capies'] === undefined
              ? 1
              : positive(values['max-capies']),
          maxConcurrency:
            values['max-concurrency'] === undefined
              ? 1
              : positive(values['max-concurrency']),
        }),
      );
    } else if (command === 'remove') {
      sequence.delete(index);
    } else if (command === 'enable' || command === 'disable') {
      doc.setIn(['herds', index, 'enabled'], command === 'enable');
    } else {
      if (values.role !== undefined)
        doc.setIn(['herds', index, 'role'], values.role);
      if (values.model !== undefined)
        doc.setIn(['herds', index, 'model'], values.model);
      if (values['max-capies'] !== undefined)
        doc.setIn(
          ['herds', index, 'maxCapies'],
          positive(values['max-capies']),
        );
      if (values['max-concurrency'] !== undefined)
        doc.setIn(
          ['herds', index, 'maxConcurrency'],
          positive(values['max-concurrency']),
        );
      let updated: string[] | undefined;
      if (values.tags !== undefined) updated = tags(values.tags);
      if (command === 'tag') {
        updated = changeTag(herd.tags, action!, tag!);
      }
      if (updated !== undefined) {
        doc.deleteIn(['herds', index, 'capabilities']);
        doc.setIn(['herds', index, 'tags'], updated);
      }
    }
  });
}

function updateConfig(
  path: string,
  edit: (
    doc: ReturnType<typeof parseDocument>,
    config: ReturnType<typeof loadConfig>,
  ) => void,
) {
  // Serialize edits made by this command. Also check for edits by other tools before replacing the file.
  const lock = path + '.lock';
  const lockFd = openSync(lock, 'wx', 0o600);
  let temp: string | undefined;
  try {
    const original = readFileSync(path, 'utf8');
    const config = loadConfig(path);
    const doc = parseDocument(original);
    if (doc.errors.length) throw doc.errors[0];
    edit(doc, config);
    temp = join(dirname(path), '.' + randomUUID() + '.tmp');
    writeFileSync(temp, doc.toString(), {
      flag: 'wx',
      mode: statSync(path).mode & 0o777,
    });
    loadConfig(temp);
    if (readFileSync(path, 'utf8') !== original)
      throw new Error('Configuration changed during edit; retry');
    renameSync(temp, path);
    temp = undefined;
    console.log(
      'Saved ' + path + '. Restart the runner to apply the new configuration.',
    );
  } finally {
    if (temp && existsSync(temp)) unlinkSync(temp);
    closeSync(lockFd);
    unlinkSync(lock);
  }
}

export const hostHelp = `Usage: capy-runner host tag <command> [--config PATH]
  list
  add TAG
  remove TAG
Alias: capy-runner host tags`;

export async function hostCommand(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { config: { type: 'string' } },
  });
  const [group, action, tag, ...extra] = positionals;
  const list =
    (group === 'tags' && action === undefined) ||
    (group === 'tag' && action === 'list' && tag === undefined);
  const mutate =
    group === 'tag' &&
    (action === 'add' || action === 'remove') &&
    tag !== undefined;
  if (
    extra.length ||
    (!list && !mutate) ||
    (mutate && (!tag!.trim() || tag !== tag!.trim() || tag!.includes(',')))
  ) {
    throw new Error(hostHelp);
  }
  const path = resolve(
    values.config ??
      join(process.env.CAPY_HOME || join(homedir(), '.capy'), 'capy.conf'),
  );
  if (list) {
    for (const item of loadConfig(path).host.tags ?? []) console.log(item);
    return;
  }
  updateConfig(path, (doc, config) => {
    const result = changeTag(config.host.tags ?? [], action!, tag!);
    doc.setIn(['host', 'tags'], result);
  });
}
