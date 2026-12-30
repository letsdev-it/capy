import { answerRules, readAnswer, ResultConfig, resultSchema } from './results';
import { renderTemplate } from './template';

const choice: ResultConfig = {
  type: 'choice',
  options: [
    { id: 'dev', label: 'DEV is right' },
    { id: 'rev', label: 'REV is right' },
  ],
};
const list: ResultConfig = {
  type: 'json',
  schema: {
    type: 'array',
    items: { type: 'object', required: ['title'] },
  },
};
const block = (value: unknown) =>
  `\`\`\`json\n${JSON.stringify({ result: value })}\n\`\`\``;

describe('the answer of a Capy', () => {
  it.each<[string, ResultConfig, unknown, string]>([
    ['yes', { type: 'boolean' }, true, 'yes'],
    ['no', { type: 'boolean' }, false, 'no'],
    ['a choice', choice, 'rev', 'rev'],
    ['text', { type: 'text' }, 'Because.', 'done'],
    ['zero', { type: 'number' }, 0, 'done'],
    ['JSON', list, [{ title: 'Bug' }], 'done'],
  ])('is read when it is %s', (_, result, value, exit) => {
    expect(readAnswer(result, block(value))).toEqual({ ok: true, exit, value });
  });

  it('is found without a block, with words around it, and as the last one', () => {
    const boolean: ResultConfig = { type: 'boolean' };
    const yes = { ok: true, exit: 'yes', value: true };
    expect(readAnswer(boolean, '{"result": true}')).toEqual(yes);
    expect(readAnswer(boolean, 'So: {"result": true}. Done')).toEqual(yes);
    expect(readAnswer(boolean, `${block(false)}\nNo:\n${block(true)}`)).toEqual(
      yes,
    );
  });

  it.each<[string, ResultConfig, string | undefined, RegExp]>([
    ['nothing', { type: 'boolean' }, undefined, /no final message/],
    ['only words', { type: 'boolean' }, 'Yes!', /no JSON of the form/],
    ['another type', { type: 'boolean' }, block('yes'), /must be boolean/],
    ['an unknown option', choice, block('both'), /must be equal to one of/],
    [
      'JSON of another shape',
      list,
      block([{}]),
      /result\/0 must have required/,
    ],
  ])('is refused when it is %s', (_, result, text, problem) => {
    expect(readAnswer(result, text)).toEqual({
      ok: false,
      problem: expect.stringMatching(problem),
    });
  });

  it('is described by a schema, with the meaning of the options', () => {
    expect(answerRules(choice)).toContain('{"enum":["dev","rev"]}');
    expect(answerRules(choice)).toContain('- "dev": DEV is right');
  });

  it('has settings that make sense', () => {
    const problems = (value: unknown) => !resultSchema.safeParse(value).success;
    expect(problems({ type: 'choice', options: [choice.options[0]] })).toBe(
      true,
    );
    expect(
      problems({
        type: 'choice',
        options: [choice.options[0], choice.options[0]],
      }),
    ).toBe(true);
    expect(problems({ type: 'json', schema: { type: 'nonsense' } })).toBe(true);
    expect(problems(list)).toBe(false);
  });
});

describe('an order written in a workflow', () => {
  it('replaces variables once', () => {
    const values: Record<string, unknown> = {
      'task.title': '{{results.a}}',
      'results.a': 'secret',
      'results.b': { x: 1 },
    };
    expect(
      renderTemplate(
        '{{ task.title }} {{results.a}} {{results.b}} {{results.c}}',
        variable => values[variable],
      ),
    ).toBe('{{results.a}} secret {"x":1} (nothing)');
  });
});
