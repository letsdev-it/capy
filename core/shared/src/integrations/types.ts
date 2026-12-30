import type { GitCredentials, GitReader, GitWriter } from './git';

/**
 * The contracts of integrations: what a provider module tells
 * Capy about itself and what a configured Git integration gives back. They
 * are the same whoever hosts Core. A source brings goals from another
 * board.
 */
export type Kind = 'connection' | 'git' | 'source';

export type Item = {
  id: string;
  name: string;
  kind: Kind;
  provider: string;
  enabled: boolean;
  version: number;
  config: Record<string, unknown>;
};

export type Field = {
  key: string;
  label: string;
  type:
    | 'text'
    | 'number'
    | 'boolean'
    | 'credential'
    | 'connection'
    /** A workflow that divides goals. */
    | 'planning'
    | 'json'
    | 'list';
  required?: boolean;
  default?: unknown;
  help?: string;
  role?: string;
};

export type Provider = {
  id: string;
  title: string;
  version: number;
  credentials: { id: string; label: string; role?: string }[];
  fields: Partial<Record<Kind, Field[]>>;
};

export type GitRuntime = {
  repositories: string[];
  apps: GitCredentials;
  reader: GitReader;
  /** Without it old pull requests are left to people. */
  writer?: GitWriter;
  cloneUrl?: (repo: string) => string;
};

/** Something on another board that may become a goal. */
export type SourceItem = {
  /** Its id there, which never changes. */
  ref: string;
  /** As people know it, e.g. `WEB-12`. */
  key: string;
  url: string;
  title: string;
  description: string;
  /** `owner/name`, when it says which repository it is about. */
  repo: string | null;
  stage: 'open' | 'started' | 'done' | 'canceled';
  /** Whether it is handed to Capy now, e.g. by a label. */
  wanted: boolean;
};

/** Another board, as Core sees it. Everything may fail and is tried again. */
export interface GoalSource {
  /** Everything that is handed to Capy and is not over. */
  wanted(): Promise<SourceItem[]>;
  /** Null for those that are not there or cannot be seen. */
  read(refs: string[]): Promise<Map<string, SourceItem | null>>;
  /** The same key never gives a second comment. */
  comment(ref: string, text: string, key: string): Promise<void>;
  move(ref: string, to: 'started' | 'done'): Promise<void>;
}

export type SourceRuntime = {
  /** Of its settings. */
  id: string;
  name: string;
  provider: string;
  /** The Planning workflow that divides its goals. */
  workflow: string;
  /** For items that name none. */
  repo: string | null;
  /** Where work on `repo` begins and goes; its main branch when not given. */
  baseBranch: string | null;
  source: GoalSource;
};

/** Where requests of workflows go, with the secrets they need. */
export type HttpConnection = {
  baseUrl: string;
  headers: Record<string, string>;
};

export type Connections = ReadonlyMap<string, Item>;

export interface IntegrationProvider {
  descriptor: Provider;
  seed: Item[];
  validate(item: Item, connections: Connections): void;
  test(connection: Item): Promise<void>;
  /** A connection that HTTP requests of workflows may use. */
  createHttp?(item: Item): HttpConnection;
  createGit?(item: Item, connections: Connections): GitRuntime;
  createSource?(item: Item, connections: Connections): SourceRuntime;
}
