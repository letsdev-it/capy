import { z } from 'zod/v3';
import {
  NEW_TEST,
  showTest,
  type Test,
  TEST_FIELDS,
  testSchema,
} from '../comparison';
import { holds, testProblem } from '../conditions';
import { valueOf } from '../variables';
import type { BlockType } from './base';
import { registerBlock } from './registry';

const config = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('if'), test: testSchema }).strict(),
  z
    .object({
      mode: z.literal('switch'),
      /** The first one that holds wins. */
      cases: z
        .array(
          z
            .object({
              id: z
                .string()
                .regex(/^[a-z][a-z0-9_]*$/)
                .refine(id => id !== 'else', 'else is the way for the others'),
              label: z.string().min(1),
              test: testSchema,
            })
            .strict(),
        )
        .min(1)
        .refine(
          cases => new Set(cases.map(c => c.id)).size === cases.length,
          'the ids of the cases must differ',
        ),
    })
    .strict(),
]);
type Config = z.infer<typeof config>;

const testsOf = (c: Config): Test[] =>
  c.mode === 'if' ? [c.test] : c.cases.map(x => x.test);

/** Picks one of its ways by the variables of the run. */
const condition: BlockType<Config> = {
  type: 'condition',
  version: 1,
  title: 'Condition',
  description: 'Picks the way to go on by the variables of the run.',
  takes: () => 'result',
  format: 2,
  look: {
    group: 'Flow',
    icon: 'M14 4l2.29 2.29-2.88 2.88 1.42 1.42 2.88-2.88L20 10V4zm-4 0H4v6l2.29-2.29 4.71 4.7V20h2v-8.41l-5.29-5.3z',
    color: 'teal',
  },
  fields: [
    {
      kind: 'variants',
      key: 'mode',
      label: 'Ways out',
      options: [
        {
          value: 'if',
          label: 'Yes or no',
          initial: { test: NEW_TEST },
          fields: [
            {
              kind: 'group',
              key: 'test',
              label: 'Yes, when',
              fields: TEST_FIELDS,
            },
          ],
        },
        {
          value: 'switch',
          label: 'Several cases',
          initial: {
            cases: [{ id: 'case_1', label: 'Case 1', test: NEW_TEST }],
          },
          fields: [
            {
              kind: 'list',
              key: 'cases',
              label: 'Cases, the first that holds wins',
              add: 'Add a case',
              identity: 'id',
              item: [
                { kind: 'text', key: 'label', label: 'Label' },
                {
                  kind: 'group',
                  key: 'test',
                  label: 'When',
                  fields: TEST_FIELDS,
                },
              ],
              initial: { id: 'case', label: '', test: NEW_TEST },
            },
          ],
        },
      ],
    },
  ],
  offers: [
    {
      title: 'Condition',
      description: 'Picks the way to go on by the variables of the run.',
      config: { mode: 'if', test: NEW_TEST },
    },
  ],
  describe: (c, showText = t => t) => {
    // A comparison names a variable without braces.
    const show = (reference: string) =>
      showText(`{{${reference}}}`).slice(2, -2);
    return c.mode === 'if'
      ? [{ label: 'Condition', value: showTest(c.test, show) }]
      : c.cases.map(x => ({ label: x.label, value: showTest(x.test, show) }));
  },
  config,
  outputs: c =>
    (c.mode === 'if'
      ? [
          { id: 'yes', label: 'Yes' },
          { id: 'no', label: 'No' },
        ]
      : [
          ...c.cases.map(({ id, label }) => ({ id, label })),
          { id: 'else', label: 'Otherwise' },
        ]
    ).map(output => ({ ...output, gives: 'result' as const, required: true })),
  problems: (name, workflow) =>
    testsOf(workflow.blocks[name].config as Config).flatMap(test => {
      const problem = testProblem(workflow, test);
      return problem ? [`${name}: ${problem}`] : [];
    }),
  choose: (c, { scope }) => {
    if (c.mode === 'if') return holds(c.test, scope) ? 'yes' : 'no';
    return c.cases.find(x => holds(x.test, scope))?.id ?? 'else';
  },
  explain: (c, scope, show) => {
    const tests = testsOf(c);
    const held = tests.findIndex(test => holds(test, scope));
    return (held < 0 ? tests : tests.slice(0, held + 1)).map((test, i) => ({
      text: showTest(test, show),
      holds: i === held,
      values: [
        test.left,
        ...('variable' in test.right ? [test.right.variable] : []),
      ]
        .filter(reference => !reference.startsWith('const.'))
        .map(reference => ({
          name: show(reference),
          value: valueOf(scope, reference) ?? null,
        })),
    }));
  },
};
registerBlock(condition);
