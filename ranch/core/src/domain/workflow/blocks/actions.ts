import type { z } from 'zod/v3';
import type { Variables, VariableType } from '../variables';
import { actStep } from '../actStep';
import type { BlockField, BlockLook, BlockType } from './base';
import { registerBlock } from './registry';

/**
 * Blocks the system runs itself. An action is one file: its settings,
 * its code and what it gives. The engine starts it, repeats it and asks a
 * person when needed, so an action only says how it ended.
 */

export type ActionResult =
  | {
      kind: 'done';
      /** The way out; the first one when not given. */
      exit?: string;
      output: Record<string, unknown>;
    }
  /** Surely nothing happened. `retry` when it may work a moment later. */
  | {
      kind: 'failed';
      reason: string;
      retry?: boolean;
      output?: Record<string, unknown>;
    }
  /** It may have happened, so it is not repeated without asking. */
  | { kind: 'unknown'; reason: string };

/** Where a connection of Settings leads, with the secrets it needs. */
export type HttpConnection = {
  baseUrl: string;
  headers: Record<string, string>;
};

export type ActionContext = {
  /** The same for every attempt of a step, so the other side can tell. */
  key: string;
  /** Aborted at the time limit and when the step is no longer needed. */
  signal: AbortSignal;
  /** Undefined when there is no such enabled connection. */
  connection(id: string): HttpConnection | undefined;
  fetch: typeof fetch;
};

/** Fills in texts of the settings with the variables of the run. */
export type Fill = {
  /** `change` is applied to every value that is put in. */
  text(template: string, change?: (value: string) => string): string;
  /** The value itself when the text is one variable and nothing else. */
  value(template: string): unknown;
};

export type Action<Config = any, Request = any> = {
  type: string;
  version: number;
  title: string;
  description: string;
  /** Of the group Actions when not given. */
  look?: Partial<BlockLook>;
  config: z.ZodType<Config, z.ZodTypeDef, unknown>;
  /** The form for the settings, and what they are at first. */
  fields: BlockField[];
  initial: Record<string, unknown>;
  describe(
    config: Config,
    show: (text: string) => string,
  ): { label: string; value: string }[];
  /** All texts with variables, so that they can be checked. */
  templates(config: Config): string[];
  /** The ways out besides `failed`, which every action has. */
  outputs: { id: string; label: string }[];
  variables: Record<string, VariableType>;
  save(previous: Variables, output: Record<string, unknown>): Variables;
  /** What it works with, e.g. a connection; shown while a task waits for it. */
  target?(config: Config): string;
  /** Whether doing it twice is the same as doing it once. */
  repeatable(config: Config): boolean;
  /**
   * Everything that depends on variables, worked out once and stored before
   * the first attempt. It must not contain secrets.
   */
  prepare(config: Config, fill: Fill): Request;
  run(request: Request, context: ActionContext): Promise<ActionResult>;
  /** What came of it, in a line for people. */
  show?(output: Record<string, unknown>): string;
};

/** How long an attempt may take. */
export const ACTION_LIMIT_MS = 30_000;

/** Adds an action to the blocks; nothing else has to be changed for it. */
export const registerAction = (action: Action) =>
  registerBlock(actionBlock(action));

function actionBlock(action: Action): BlockType {
  const shown = (output: Record<string, unknown>) =>
    [
      output.exit === 'failed' ? `Failed: ${output.reason}` : '',
      action.show?.(output),
    ]
      .filter(Boolean)
      .join('\n');
  return {
    type: action.type,
    version: action.version,
    title: action.title,
    description: action.description,
    takes: () => 'result',
    format: 2,
    look: {
      group: 'Actions',
      icon: 'M7 2v11h3v9l7-12h-4l4-8z',
      color: 'violet',
      ...action.look,
    },
    fields: action.fields,
    offers: [
      {
        title: action.title,
        description: action.description,
        config: action.initial,
      },
    ],
    config: action.config,
    step: (id, workflow) => actStep(id, workflow, action, shown),
    shows: (_config, output) => shown(output) || null,
    describe: (config, show = text => text) => action.describe(config, show),
    templates: action.templates,
    outputs: () => [
      ...action.outputs.map(output => ({
        ...output,
        gives: 'result' as const,
        required: true,
      })),
      // Without it a person is asked.
      {
        id: 'failed',
        label: 'Failed',
        gives: 'result' as const,
        required: false,
      },
    ],
    variables: () => ({ ...action.variables, error: 'string' }),
    save: (previous, output) => ({
      ...action.save(previous, output),
      ...(output.exit === 'failed' ? { error: output.reason } : {}),
    }),
  };
}
