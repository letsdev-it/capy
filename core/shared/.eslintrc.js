const common = [
  {
    group: ['*.stories*', '*.test*', '**/__testUtils__/**', '**/__mocks__/**'],
  },
  {
    group: ['@backstage/*', '@letsdev-it/*'],
    message: 'Capy Core does not depend on Backstage or Capy packages (D75).',
  },
];

const layer = (files, groups, message) => ({
  files,
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          ...common,
          ...groups.map(group => ({ group: [group], message })),
        ],
      },
    ],
  },
});

const storeMessage =
  'only application/ may write to the board; read through store/read (D75).';
const upper = ['application', 'runner', 'api'];
const above = (...layers) =>
  layers.flatMap(l => [`../${l}`, `../${l}/**`, `../../${l}`, `../../${l}/**`]);

// D75: layers of Capy Core. The core never depends on Backstage or on other
// Capy packages; the host passes in small interfaces instead.
module.exports = require('@backstage/cli-module-eslint/config/factory')(
  __dirname,
  {
    overrides: [
      // Everything in src: no Backstage, no Capy packages.
      layer(['src/**'], [], ''),
      // domain: pure rules, imports only itself.
      layer(
        ['src/domain/**'],
        ['knex', 'express', ...above('store', ...upper)],
        'domain is pure: it imports only itself (D75).',
      ),
      // integrations: contracts of providers, imports only itself.
      layer(
        ['src/integrations/**'],
        ['knex', 'express', ...above('domain', 'store', ...upper)],
        'integrations hold contracts only: they import only themselves (D75).',
      ),
      // store: persistence, may import domain and knex.
      layer(
        ['src/store/**'],
        above(...upper),
        'store may import only domain and knex (D75).',
      ),
      // application: the only layer that writes to the board, hosts and herds.
      // It may import domain and store, not the layers above it.
      layer(
        ['src/application/**'],
        above('runner', 'api'),
        'application may import only domain and store (D75).',
      ),
      // runner and api: may import application and store/read only, so every
      // command that changes the board passes through application (the Ranch Foreman).
      {
        files: ['src/runner/**', 'src/api/**'],
        rules: {
          'no-restricted-imports': [
            'error',
            {
              // The store index re-exports the writers.
              paths: ['../store', '../../store'].map(name => ({
                name,
                message: storeMessage,
              })),
              patterns: [
                ...common,
                {
                  // Everything in the store except store/read.
                  group: ['**/store/*', '!**/store/read'],
                  message: storeMessage,
                },
              ],
            },
          ],
        },
      },
    ],
  },
);
