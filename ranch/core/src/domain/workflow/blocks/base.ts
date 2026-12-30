import type { z } from 'zod/v3';
import type { RunFacts, Scope, Variables, VariableType } from '../variables';
import type { StepDefinition } from '../types';
import type { WorkflowBlock, WorkflowDefinition } from '../definition';

/**
 * What a block is to the engine. A block says everything about
 * itself here and registers itself; neither the engine nor another block knows
 * it by name. Only blocks of one set, such as prompts and the Capies they give
 * orders to, may know each other.
 */

/**
 * How people set one setting. A block builds its form of these; the
 * editor knows the kinds and never the block.
 */
export type BlockField = { key: string; label: string; help?: string } & (
  | {
      kind: 'choice';
      options: { value: string; label: string }[];
      /** What it means to pick nothing, when that is fine. */
      none?: string;
    }
  /** More than zero, or not there at all. */
  | { kind: 'number' }
  /** Picked from what the installation has, e.g. its connections. */
  | { kind: 'source'; source: string }
  | { kind: 'text'; lines?: true; variables?: true; optional?: true }
  /** True or not there at all. */
  | { kind: 'flag' }
  | { kind: 'json'; optional?: true }
  /** The name of a variable of the run. */
  | { kind: 'variable' }
  /** `{ value }` or `{ variable }`. */
  | { kind: 'value' }
  /** Some of the ways out of the block, by their ids. */
  | { kind: 'exits' }
  | { kind: 'group'; fields: BlockField[] }
  | {
      kind: 'list';
      item: BlockField[];
      add: string;
      initial: Record<string, unknown>;
      /**
       * The key that names an item. It gets a name of its own when it is
       * added, and a way out with that name follows a change of it.
       */
      identity?: string;
    }
  /** The key says which other settings there are. */
  | {
      kind: 'variants';
      options: {
        value: string;
        label: string;
        initial: Record<string, unknown>;
        fields: BlockField[];
      }[];
    }
);

/**
 * How a block is drawn and where people find it. A block brings its own icon,
 * so a new one needs nothing in the panel.
 */
export type BlockLook = {
  /** Blocks with the same one stand together; any text will do. */
  group: string;
  /** The path of an icon of 24 by 24. */
  icon: string;
  /** On the drawing of a run it is a Capy, in the pose of its state. */
  capy?: true;
  color: 'amber' | 'blue' | 'violet' | 'teal' | 'pink' | 'grey';
};

/** Groups that come first, in this order; others follow. */
export const GROUPS = ['Capies', 'Repository', 'People', 'Flow', 'Actions'];

/** Something people can add to a workflow: a block with its first settings. */
export type BlockOffer = {
  title: string;
  description: string;
  /** What the block is called at first; the title of the offer if not given. */
  name?: string;
  /** May still lack something; the workflow cannot be published until then. */
  config: Record<string, unknown>;
  /** A block of the same set that comes along, and the way to it. */
  then?: {
    output: string;
    type: string;
    version: number;
    name: string;
    config: Record<string, unknown>;
  };
};

/**
 * What goes from one block to the next. Two blocks can be connected when one
 * gives what the other takes.
 * - `result`: what came out of a step, of the start or of a trigger.
 * - `order:…`: what a Capy is to do; known only in the set of prompts and Capies.
 */
export type Passed = 'result' | `order:${string}`;

/**
 * Something that is true about a run at a block, whatever way it came. A block
 * may need some, and outputs add and drop them. The names belong to whoever
 * uses them; the engine only follows them along the ways.
 */
export type Fact = string;
/** The step before left something that can be responded to. */
export const SAID: Fact = 'something to respond to';
/** A person has accepted how the goal is divided. */
export const DIVIDED: Fact = 'accepted tasks';

/** `planning` divides goals into tasks; without a kind it does a task. */
export type WorkflowKind = 'planning';

export type BlockOutput = {
  id: string;
  label: string;
  gives: Passed;
  /** Without a way out here the workflow could not go on. */
  required: boolean;
  /** It leaves nothing to respond to; other results do. */
  silent?: boolean;
  adds?: readonly Fact[];
  drops?: readonly Fact[];
};

export type EndStatus = 'done' | 'failed' | 'canceled';

/** Why a block led where it did, for people. */
export type Check = {
  text: string;
  holds: boolean;
  values: { name: string; value: unknown }[];
};

/** `reads`: it only looks at the code. */
export type RepositoryUse = 'changes' | 'reads';

/** Something outside of the steps that a trigger can respond to. */
export type BlockEvent = {
  label: string;
  adds?: readonly Fact[];
};

export type Addition = {
  title: string;
  /** With made-up values in place of those only a run has. */
  text: string;
  /** The variable that says where it stands; without one it comes last. */
  place?: string;
  /** Whether the text has that variable now. */
  placed?: boolean;
};

export type BlockType<Config = any> = {
  type: string;
  version: number;
  title: string;
  description: string;
  takes(config: Config): Passed;
  /** Said to people when something else leads here. */
  follows?(config: Config): string;
  /** Said to people when it leads where it cannot. */
  leads?: string;
  /** The only kind of workflows it may be in; any when not given. */
  only?(config: Config): WorkflowKind | undefined;
  /** The only formats of workflows it may be in; both when not given. */
  format?: 1 | 2;
  look: BlockLook;
  fields: BlockField[];
  /** Without any the block can only be in workflows that already have it. */
  offers?: BlockOffer[];
  /**
   * The same block in a newer version that does more, with the settings carried
   * over. People decide about it in a draft; nothing published changes.
   */
  newer?(config: Config): { version: number; config: Record<string, unknown> };
  /** The settings to show, when they are more than picked options. */
  describe?(
    config: Config,
    /** A text with its variables as people read them. */
    show?: (text: string) => string,
  ): { label: string; value: string }[];
  config: z.ZodTypeAny;
  outputs(config: Config): BlockOutput[];
  /** What later blocks can read of it, by name. */
  variables?(config: Config): Record<string, VariableType>;
  /**
   * Works that out when a step of the block ends. It gets what the block gave
   * before in the run, which is empty the first time.
   */
  save?(previous: Variables, output: any, config: Config): Variables;
  /**
   * What can be read of it before it has given anything, e.g. an address to
   * pass on. `round` is the next time the run comes to it.
   */
  known?(block: string, round: number, run: RunFacts): Variables;
  /**
   * What it makes of a signal from another system. Only blocks with
   * this have an address.
   */
  accepts?(
    config: Config,
    body: unknown,
  ): { ok: true; value: unknown } | { ok: false; problem: string };
  /** The texts in the settings that may have variables. */
  templates?(config: Config): string[];
  /**
   * Variables only its own texts can have, read as `order.<name>`: what
   * is known when the order is written, and the places of what `adds` says.
   */
  own?(config: Config): Record<string, VariableType>;
  /** What the system says besides the texts, for people who write them. */
  adds?(id: string, workflow: WorkflowDefinition): Addition[];
  /** What has to be true on every way to the block. */
  needs?(config: Config, workflow: WorkflowDefinition): readonly Fact[];
  /** Whatever else the block can tell to be wrong about its place. */
  problems?(name: string, workflow: WorkflowDefinition): string[];

  // What it does when a run comes to it: one of these, or nothing when
  // another block does the step it orders or people act elsewhere.

  /** Opens a step. */
  step?(id: string, workflow: WorkflowDefinition): StepDefinition;
  /** Picks a way at once, without a step. */
  choose?(config: Config, at: { scope: Scope; passes: number }): string;
  /** Ends the task. */
  ends?(config: Config): EndStatus;
  /**
   * People act on it at another place, and its outputs say what they did. The
   * run stays here without a step.
   */
  elsewhere?: boolean;

  /** The comparisons behind `choose`. */
  explain?(
    config: Config,
    scope: Scope,
    show: (reference: string) => string,
  ): Check[];
  /** Outputs of `choose` that are taken a limited number of times. */
  bounded?: readonly string[];
  /** What came out of its last step, for people. */
  shows?(config: Config, output: Record<string, unknown>): string | null;
  /** What the block does with the repository of the task, if anything. */
  repository?(config: Config): RepositoryUse | undefined;
  /** What triggers may respond to when the block is in the workflow. */
  events?: Record<string, BlockEvent>;
};

export const choice = (
  key: string,
  label: string,
  options: Record<string, string>,
) =>
  ({
    kind: 'choice',
    key,
    label,
    options: Object.entries(options).map(([value, text]) => ({
      value,
      label: text,
    })),
  } as const satisfies BlockField);

export type { WorkflowBlock, WorkflowDefinition };
