import type {
  AuthService,
  BackstageCredentials,
} from '@backstage/backend-plugin-api';
import type { ActionsRegistryService } from '@backstage/backend-plugin-api/alpha';
import { InputError, NotAllowedError } from '@backstage/errors';
import { goalBody, goalFields, type Goals } from '@letsdev-it/capy-ranch-core';

export function registerGoalActions(
  registry: ActionsRegistryService,
  auth: AuthService,
  goals: Pick<Goals, 'create' | 'get'>,
) {
  function requireUser(credentials: BackstageCredentials) {
    if (!auth.isPrincipal(credentials, 'user')) {
      throw new NotAllowedError('Goal actions require a signed-in user');
    }
    return credentials.principal.userEntityRef;
  }

  registry.register({
    name: 'create-goal',
    title: 'Create a Capy Ranch Goal',
    description:
      'Start a Goal with explicit tasks or a Planning workflow. Use the same requestId when retrying the same input.',
    schema: {
      input: () => goalFields,
      output: z =>
        z.object({
          goalId: z.string(),
          taskIds: z.record(z.string()),
        }),
    },
    attributes: { destructive: false },
    async action({ input, credentials }) {
      const user = requireUser(credentials);
      // The registry has user credentials but no request socket to verify guest access.
      if (user.toLowerCase() === 'user:default/guest') {
        throw new NotAllowedError(
          'Creating Goals via actions requires a non-guest user',
        );
      }
      return { output: await createGoalAsUser(goals, input, user) };
    },
  });

  registry.register({
    name: 'get-goal',
    title: 'Read a Capy Ranch Goal',
    description: 'Read a Goal by ID, including its current board status.',
    schema: {
      input: z => z.object({ goalId: z.string().min(1) }),
      output: z =>
        z.object({
          id: z.string(),
          title: z.string(),
          description: z.string(),
          status: z.enum([
            'planned',
            'in_progress',
            'done',
            'canceled',
            'superseded',
          ]),
          supersededBy: z.string().nullable(),
          version: z.number(),
        }),
    },
    attributes: { readOnly: true, idempotent: true },
    async action({ input, credentials }) {
      requireUser(credentials);
      return { output: await goals.get(input.goalId) };
    },
  });
}

export async function createGoalAsUser(
  goals: Pick<Goals, 'create'>,
  input: unknown,
  user: string,
) {
  const parsed = goalBody.safeParse(input);
  if (!parsed.success) throw new InputError('Supply either tasks or planning');
  const { result, goalId, taskIds } = await goals.create(parsed.data, user);
  if (result && !result.ok) {
    throw new InputError(result.rejections.map(r => r.message).join('. '));
  }
  return { goalId, taskIds };
}
