import type { RootConfigService } from '@backstage/backend-plugin-api';
import { capabilityChecksSchema, readCapabilityChecks } from './capabilityChecks';

function config(entries?: { name: string; command: string }[]) {
  return {
    getOptionalConfigArray: () =>
      entries?.map(entry => ({
        getString: (key: 'name' | 'command') => entry[key],
      })),
  } as unknown as RootConfigService;
}

describe('capability checks', () => {
  it('uses defaults unless overridden, including by an empty list', () => {
    expect(readCapabilityChecks(config())).toContainEqual({ name: 'git', command: 'git' });
    expect(readCapabilityChecks(config([]))).toEqual([]);
    const custom = [{ name: 'python', command: 'python3' }];
    expect(readCapabilityChecks(config(custom))).toEqual(custom);
  });

  it('rejects duplicate names, too many entries and non basenames', () => {
    const valid = { name: 'git', command: 'git' };
    expect(capabilityChecksSchema.safeParse([valid, valid]).success).toBe(false);
    expect(capabilityChecksSchema.safeParse(
      Array.from({ length: 129 }, (_, i) => ({ name: `tool${i}`, command: 'git' })),
    ).success).toBe(false);
    for (const command of ['../git', '/bin/git', 'git status', 'git;whoami', '-git', 'a'.repeat(64)]) {
      expect(capabilityChecksSchema.safeParse([{ name: 'git', command }]).success).toBe(false);
    }
    expect(capabilityChecksSchema.safeParse([{ ...valid, args: [] }]).success).toBe(false);
  });
});
