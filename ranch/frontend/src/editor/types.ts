import type { Layout, Look } from '../workflowTypes';

/** The shapes of the editor's part of the API. */

export type Option = { value: string; label: string };
export type Settings = Record<string, unknown>;

export type Field = { key: string; label: string; help?: string } & (
  | { kind: 'choice'; options: Option[]; none?: string }
  | { kind: 'number' }
  | { kind: 'text'; lines?: true; variables?: true; optional?: true }
  | { kind: 'flag' }
  | { kind: 'json'; optional?: true }
  | { kind: 'variable' }
  | { kind: 'value' }
  | { kind: 'exits' }
  | { kind: 'group'; fields: Field[] }
  | {
      kind: 'list';
      item: Field[];
      add: string;
      initial: Settings;
      identity?: string;
    }
  | {
      kind: 'variants';
      options: (Option & { initial: Settings; fields: Field[] })[];
    }
);

export type Offer = {
  title: string;
  description: string;
  name?: string;
  config: Settings;
  /** What a way to it has to give. */
  takes: string | null;
  /** The only kind of workflows it is for. */
  only?: 'planning';
  then?: {
    output: string;
    type: string;
    version: number;
    name: string;
    config: Settings;
  };
};

export type BlockKind = {
  type: string;
  version: number;
  title: string;
  description: string;
  look: Look & { group: string };
  ends: boolean;
  guarded: boolean;
  fields: Field[];
  events: { on: string; label: string }[];
  offers: Offer[];
};

export type DraftBlock = {
  type: string;
  version: number;
  title: string;
  config: Settings;
  next: Record<string, string>;
  max_passes?: number;
};
export type Constant = string | number | boolean;
export type Draft = {
  title: string;
  kind?: 'planning';
  constants: Record<string, Constant>;
  start: string | null;
  blocks: Record<string, DraftBlock>;
  triggers: { id: string; on: string; to: string | null }[];
};

export type Problem = { block?: string; at?: string; message: string };
export type Variable = { name: string; title: string; type: string };
export type Output = {
  id: string;
  label: string;
  gives: string;
  required: boolean;
};
/** `place` is the variable that puts it into the text. */
export type Addition = {
  title: string;
  text: string;
  place?: string;
  placed?: boolean;
};
export type Check = {
  problems: Problem[];
  blocks: Record<
    string,
    {
      takes: string | null;
      outputs: Output[];
      settings: { label: string; value: string }[];
      ends?: 'done' | 'failed' | 'canceled' | null;
      /** What the system says besides the texts of the block. */
      adds?: Addition[];
      /** Variables only the texts of this block can have. */
      variables?: Variable[];
      /** What it would be in a newer version of its type. */
      newer?: { version: number; config: Settings } | null;
    }
  >;
  variables: Variable[];
  /** The version new runs start with. */
  current?: number | null;
  next: number;
  changed: boolean;
};

/** Everything the editor changes; both are stored together. */
export type Work = { draft: Draft; layout: Layout };
