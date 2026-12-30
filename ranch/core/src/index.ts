/**
 * Ranch domain and execution engine. `domain` holds pure rules, `store`
 * the persistence (knex) and its migrations, `application` the Ranch Foreman inbox and
 * the services around it, `runner` the runner protocol without transport,
 * `api` the HTTP API. `createCapyCore` puts them together from interfaces
 * given by the host. No dependency on Backstage.
 *
 * Writers of the store are not exported: every command that changes the
 * board goes through `application` (the Ranch Foreman inbox).
 */
export * from './domain';
export { migrate } from './store/migrate';
export * from './store/read';
export * from './application';
export * from './runner';
export * from './telemetry';
export * from './api';
export * from './app';
