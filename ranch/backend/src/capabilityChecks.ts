import type { RootConfigService } from '@backstage/backend-plugin-api';
import { z } from 'zod/v3';

/** Executable basenames only. No paths, arguments or shell syntax. */
const basename = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,62}$/);

export const capabilityChecksSchema = z
  .array(z.object({ name: basename, command: basename }).strict())
  .max(128)
  .refine(checks => new Set(checks.map(c => c.name)).size === checks.length, {
    message: 'Capability check names must be unique',
  });

export type CapabilityCheck = z.infer<typeof capabilityChecksSchema>[number];

const defaultTools = [
  'git', 'opencode', 'gh', 'claude', 'codex', 'ollama', 'docker', 'podman',
  'kubectl', 'helm', 'terraform', 'node', 'npm', 'pnpm', 'yarn', 'bun',
  'deno', 'python3', 'uv', 'dotnet', 'java', 'mvn', 'gradle', 'go',
  'rustc', 'cargo', 'ruby', 'php', 'swift', 'xcodebuild', 'gcc', 'clang',
  'cmake', 'make', 'ffmpeg',
];

export function readCapabilityChecks(config: RootConfigService): CapabilityCheck[] {
  const configured = config.getOptionalConfigArray('capy.capabilityChecks');
  const checks = configured
    ? configured.map(c => ({ name: c.getString('name'), command: c.getString('command') }))
    : defaultTools.map(tool => ({ name: tool, command: tool }));
  return capabilityChecksSchema.parse(checks);
}
