import { createBackendModule } from '@backstage/backend-plugin-api';
import {
  capyIntegrationsExtensionPoint,
  type Item,
} from '@letsdev-it/capy-node';
import { NotAllowedError } from '@backstage/errors';
import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import request from 'supertest';
import { capyPlugin } from './plugin';

const releaseVersion = expect.stringMatching(/^\d+\.\d+\.\d+/);

describe.each([true, false])('Ranch enabled=%s', ranch => {
  it.each([true, false])(
    'serves shared settings with Specs enabled=%s',
    async specs => {
      const { server } = await startTestBackend({
        features: [
          capyPlugin,
          catalogServiceMock.factory(),
          mockServices.rootConfig.factory({
            data: {
              capy: {
                modules: {
                  ranch: { enabled: ranch },
                  specs: { enabled: specs },
                },
              },
            },
          }),
        ],
      });
      const api = request(server);
      await api.get('/api/capy/settings').expect(200);
      const about = await api.get('/api/capy/about').expect(200);
      expect(about.body).toEqual({
        connectors: [],
        modules: [
          { name: 'Core', version: releaseVersion },
          ...(ranch
            ? [
                {
                  name: 'Ranch',
                  version: releaseVersion,
                },
              ]
            : []),
          ...(specs
            ? [
                {
                  name: 'Specs',
                  version: releaseVersion,
                },
              ]
            : []),
        ],
      });
      await api.get('/api/capy/enrollment/hosts').expect(ranch ? 200 : 404);
      await api.get('/api/capy/specs/source').expect(specs ? 400 : 404);
      const actions = await api
        .get('/api/capy/.backstage/actions/v1/actions')
        .expect(200);
      const names = JSON.stringify(actions.body);
      expect(names.includes('capy:create-goal')).toBe(ranch);
      expect(names.includes('capy:list-documents')).toBe(specs);
      expect(names.includes('capy:plan-goal')).toBe(specs && ranch);
    },
  );
});

it.each([true, false])(
  'uses the live shared connection in Specs with Ranch enabled=%s',
  async ranch => {
    const connection: Item = {
      id: 'docs',
      name: 'Docs',
      provider: 'example',
      kind: 'connection',
      version: 1,
      enabled: true,
      config: {},
    };
    const connector = createBackendModule({
      pluginId: 'capy',
      moduleId: 'example',
      register(env) {
        env.registerInit({
          deps: { integrations: capyIntegrationsExtensionPoint },
          async init({ integrations }) {
            integrations.register({
              descriptor: {
                id: 'example',
                title: 'Example',
                version: 1,
                credentials: [],
                fields: { connection: [] },
              },
              packageVersion: '2.3.4',
              validate() {},
              async test() {},
              seed: [connection],
              createSpecs(host, resolve) {
                if (host !== 'example.org') return undefined;
                return {
                  async snapshot(source) {
                    if (
                      !source.connection ||
                      !(await resolve(source.connection))
                    )
                      throw new NotAllowedError('Connection unavailable');
                    return {
                      branch: 'main',
                      revision: 'a'.repeat(40),
                      files: ['index.md'],
                    };
                  },
                  read: async () => '# Example',
                  pulls: jest.fn(),
                  history: jest.fn(),
                  propose: jest.fn(),
                };
              },
            });
          },
        });
      },
    });
    const entityRef = 'component:default/docs';
    const { server } = await startTestBackend({
      features: [
        capyPlugin,
        connector,
        catalogServiceMock.factory({
          entities: [
            {
              apiVersion: 'backstage.io/v1alpha1',
              kind: 'Component',
              metadata: {
                name: 'docs',
                annotations: {
                  'backstage.io/techdocs-ref': 'dir:.',
                  'backstage.io/managed-by-location':
                    'url:https://example.org/org/docs/blob/main/catalog-info.yaml',
                },
              },
            },
          ],
        }),
        mockServices.rootConfig.factory({
          data: {
            capy: {
              modules: {
                ranch: { enabled: ranch },
                specs: {
                  sources: [
                    {
                      entityRef,
                      host: 'example.org',
                      repo: 'org/docs',
                      directory: 'docs',
                      connection: 'docs',
                      workflow: 'plan_without_code',
                      planners: ['user:default/mock'],
                    },
                  ],
                },
              },
            },
          },
        }),
      ],
    });
    const api = request(server);
    const about = await api.get('/api/capy/about').expect(200);
    expect(about.body).toEqual({
      modules: [
        { name: 'Core', version: releaseVersion },
        ...(ranch
          ? [
              {
                name: 'Ranch',
                version: releaseVersion,
              },
            ]
          : []),
        { name: 'Specs', version: releaseVersion },
      ],
      connectors: [{ name: 'Example', version: '2.3.4' }],
    });
    const read = () => api.get('/api/capy/specs/source').query({ entityRef });
    const result = await read().expect(200);
    expect(result.body).toMatchObject({ files: ['index.md'], canPlan: ranch });
    const plan = () =>
      api.post('/api/capy/specs/goals').send({
        entityRef,
        path: 'index.md',
        revision: 'a'.repeat(40),
        title: 'Example',
        requestId: 'example-1234',
      });
    const status = ranch ? 200 : 404;
    const { body: created } = await plan().expect(status);
    expect(Boolean(created.goalId)).toBe(ranch);
    expect((await plan().expect(status)).body.goalId).toBe(created.goalId);
    if (ranch) {
      await api.get(`/api/capy/board/goals/${created.goalId}`).expect(200);
    }
    const { body } = await api.get('/api/capy/settings').expect(200);
    await api
      .put('/api/capy/settings')
      .send({
        revision: body.revision,
        items: [{ ...connection, enabled: false }],
      })
      .expect(200);
    await read().expect(403);
  },
);
