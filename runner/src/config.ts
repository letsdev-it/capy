import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

/**
 * Local runner configuration: the source of truth for the host and its herds
 * Only published fields go to the catalog; tokens and tool settings
 * stay on the host.
 */

const name = z
  .string()
  .max(63)
  .regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/i, 'invalid name');

const herdSchema = z
  .object({
    name,
    enabled: z.boolean().optional(),
    description: z.string().optional(),
    tool: z.literal('opencode'),
    /** provider/model, e.g. lmstudio/openai/gpt-oss-20b */
    model: z.string().regex(/^[^/]+\/.+$/, 'expected provider/model'),
    capabilities: z.array(z.string()).optional(),
    tags: z.array(z.string().trim().min(1)).optional(),
    role: z.string().trim().min(1),
    skills: z.array(z.string()).optional(),
    maxCapies: z.number().int().min(1),
    maxConcurrency: z.number().int().min(1),
  })
  .strict()
  .transform(({ tags, capabilities, ...herd }) => ({
    ...herd,
    tags: [...new Set(tags ?? capabilities ?? [])],
  }))
  .refine(h => h.maxConcurrency <= h.maxCapies, {
    message: 'maxConcurrency must not exceed maxCapies',
  });

const configSchema = z.object({
  backstage: z.object({
    url: z.string().url(),
    /** Name of the environment variable holding the runner token. */
    tokenEnv: z.string().default('CAPY_RUNNER_TOKEN'),
  }),
  host: z.object({
    name,
    description: z.string().optional(),
    type: z.enum(['workstation', 'server']),
    os: z.string().default(process.platform),
    gui: z.boolean().default(false),
    tags: z.array(z.string().trim().min(1)).optional(),
    capabilities: z.array(z.string()).default([]),
  }),
  herds: z.array(herdSchema),
  /** Where the local journal lives. Absolute, or relative to the config file. */
  dataDir: z.string().default('data'),
  /** Work area: one subdirectory per Capy. Absolute, or relative to the config file. */
  workDir: z.string().default('work'),
  heartbeatSeconds: z.number().int().min(5).default(30),
});

export type HerdConfig = z.infer<typeof herdSchema>;
export type RunnerConfig = z.infer<typeof configSchema> & {
  dataDir: string;
  workDir: string;
};

export function loadConfig(path: string): RunnerConfig {
  const parsed = configSchema.parse(parse(readFileSync(path, 'utf8')));
  const names = parsed.herds.map(h => h.name);
  if (new Set(names).size !== names.length) {
    throw new Error('herd names must be unique');
  }
  return {
    ...parsed,
    dataDir: resolve(dirname(path), parsed.dataDir),
    workDir: resolve(dirname(path), parsed.workDir),
  };
}

/** The registration payload: published fields only. */
export function registration(config: RunnerConfig) {
  const { name: _name, ...host } = config.host;
  return {
    host,
    herds: config.herds.map(h => ({
      name: h.name,
      ...(h.enabled === false ? { enabled: false } : {}),
      ...(h.description ? { description: h.description } : {}),
      tool: h.tool,
      model: h.model,
      tags: h.tags,
      role: h.role,
      ...(h.skills ? { skills: h.skills } : {}),
      maxCapies: h.maxCapies,
      maxConcurrency: h.maxConcurrency,
    })),
  };
}
