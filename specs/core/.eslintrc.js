module.exports = require('@backstage/cli-module-eslint/config/factory')(
  __dirname,
  {
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [
          { group: ['@backstage/*', '@letsdev-it/*', '**/capy-core/**', '**/capy-backend/**'],
            message: 'Keep Capy Specs Core independent of Backstage and Ranch.' },
        ] },
      ],
    },
  },
);
