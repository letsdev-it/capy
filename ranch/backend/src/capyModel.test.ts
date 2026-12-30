import { registrationSchema, herdSpecSchema } from './capyModel';

const herd = {
  name: 'workers',
  tool: 'codex',
  tags: [],
  maxCapies: 2,
  maxConcurrency: 1,
};

const registration = (fields: object) => ({
  host: { type: 'server', os: 'linux', gui: false, capabilities: [] },
  herds: [{ ...herd, ...fields }],
});

describe('herd roles', () => {
  it('accepts a single role and drops unpublished fields', () => {
    expect(
      registrationSchema.parse(
        registration({ role: 'developer', apiKey: 'secret' }),
      ).herds,
    ).toEqual([{ ...herd, role: 'developer' }]);
  });

  it('preserves the runner switch in registrations', () => {
    expect(
      registrationSchema.parse(
        registration({ role: 'developer', enabled: false }),
      ).herds[0].enabled,
    ).toBe(false);
    expect(
      registrationSchema.safeParse(
        registration({ role: 'developer', enabled: 'false' }),
      ).success,
    ).toBe(false);
  });

  it('rejects missing roles, multiple roles and contradictory fields', () => {
    for (const fields of [
      {},
      { role: null },
      { roles: [] },
      { roles: ['developer'] },
      { roles: ['developer', 'reviewer'] },
      { role: 'developer', roles: ['developer'] },
      { role: 'developer', roles: ['reviewer'] },
      { role: 'developer', roles: ['developer', 'reviewer'] },
      { role: 'developer', roles: null },
    ]) {
      expect(registrationSchema.safeParse(registration(fields)).success).toBe(
        false,
      );
    }
  });

  it('requires a role in the catalog projection', () => {
    expect(
      herdSpecSchema.safeParse({ ...herd, host: 'runner', role: null }).success,
    ).toBe(false);
  });
});

it('normalizes legacy herd labels separately from detected host capabilities', () => {
  const input = registration({ role: 'developer' });
  const [first] = input.herds;
  const { tags: _tags, ...legacy } = first;
  const parsed = registrationSchema.parse({
    ...input,
    herds: [{ ...legacy, capabilities: ['junior-dev'] }],
  });
  expect(parsed.herds[0].tags).toEqual(['junior-dev']);
  expect(parsed.herds[0]).not.toHaveProperty('capabilities');
});
