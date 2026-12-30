import type { Knex } from 'knex';
import * as board from './migrations/20261220000000_board';
import * as boardRunner from './migrations/20261220000001_board_runner';
import * as boardReviews from './migrations/20261220000002_board_reviews';
import * as boardFeedback from './migrations/20261220000003_board_feedback';
import * as boardReviewContext from './migrations/20261220000004_board_review_context';
import * as hostsWithHerds from './migrations/20261221000000_fleet';
import * as herdDetails from './migrations/20261221000001_fleet_herd_details';
import { migrateSettings } from '@letsdev-it/capy-core';
import * as boardEscalations from './migrations/20261221000003_board_escalations';
import * as herdRole from './migrations/20261222000001_herd_role';
import * as hostsAndHerds from './migrations/20261222000002_hosts_and_herds';
import * as herdsEnabled from './migrations/20261222000000_fleet_enabled';
import * as telemetryOutbox from './migrations/20261222000003_telemetry_outbox';
import * as workflowSteps from './migrations/20261223000000_workflow_steps';
import * as workflowDefinitions from './migrations/20261223000001_workflow_definitions';
import * as answers from './migrations/20261223000002_answers';
import * as restarts from './migrations/20261223000003_restarts';
import * as taskStatuses from './migrations/20261224000000_task_statuses';
import * as stepVariables from './migrations/20261224000001_step_variables';
import * as stepQuestions from './migrations/20261224000002_step_questions';
import * as workflowDrafts from './migrations/20261224000004_workflow_drafts';
import * as workflowFolders from './migrations/20261224000005_workflow_folders';
import * as runSource from './migrations/20261224000006_run_source';
import * as currentVersion from './migrations/20261224000007_current_version';
import * as executionUsage from './migrations/20261224000010_execution_usage';
import * as signals from './migrations/20261224000011_signals';
import * as notices from './migrations/20261224000012_notices';
import * as needSources from './migrations/20261225000001_need_sources';
import * as roleNames from './migrations/20261225000002_role_names';
import * as goals from './migrations/20261225000003_goals';
import * as goalRequests from './migrations/20261225000004_goal_requests';
import * as stepActions from './migrations/20261224000003_step_actions';

type Migration = {
  up(knex: Knex): Promise<void>;
  down(knex: Knex): Promise<void>;
};

/**
 * Migrations are defined in code, not read from a directory, so they survive
 * bundling. The names are those of the files they replace
 * (`capy-backend/migrations`), so databases where they already ran in the
 * default `knex_migrations` table do not run them again.
 */
const migrations: Record<string, Migration> = {
  '20261220000000_board.js': board,
  '20261220000001_board_runner.js': boardRunner,
  '20261220000002_board_reviews.js': boardReviews,
  '20261220000003_board_feedback.js': boardFeedback,
  '20261220000004_board_review_context.js': boardReviewContext,
  '20261221000000_fleet.js': hostsWithHerds,
  '20261221000001_fleet_herd_details.js': herdDetails,
  // Preserve the historical name for existing databases. Core owns this table now.
  '20261221000002_integration_settings.js': { async up() {}, async down() {} },
  '20261221000003_board_escalations.js': boardEscalations,
  '20261222000000_fleet_enabled.js': herdsEnabled,
  '20261222000001_herd_role.js': herdRole,
  '20261222000002_hosts_and_herds.js': hostsAndHerds,
  '20261222000003_telemetry_outbox.js': telemetryOutbox,
  '20261223000000_workflow_steps.js': workflowSteps,
  '20261223000001_workflow_definitions.js': workflowDefinitions,
  '20261223000002_answers.js': answers,
  '20261223000003_restarts.js': restarts,
  '20261224000000_task_statuses.js': taskStatuses,
  '20261224000001_step_variables.js': stepVariables,
  '20261224000002_step_questions.js': stepQuestions,
  '20261224000003_step_actions.js': stepActions,
  '20261224000004_workflow_drafts.js': workflowDrafts,
  '20261224000005_workflow_folders.js': workflowFolders,
  '20261224000006_run_source.js': runSource,
  '20261224000007_current_version.js': currentVersion,
  '20261224000010_execution_usage.js': executionUsage,
  '20261224000011_signals.js': signals,
  '20261224000012_notices.js': notices,
  '20261225000001_need_sources.js': needSources,
  '20261225000002_role_names.js': roleNames,
  '20261225000003_goals.js': goals,
  '20261225000004_goal_requests.js': goalRequests,
};

const migrationSource: Knex.MigrationSource<string> = {
  getMigrations: async () => Object.keys(migrations).sort(),
  getMigrationName: name => name,
  getMigration: async name => migrations[name],
};

/** Brings the Capy tables to the latest version. */
export async function migrate(knex: Knex): Promise<void> {
  await migrateSettings(knex);
  await knex.migrate.latest({ migrationSource });
}
