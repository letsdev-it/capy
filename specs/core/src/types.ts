export type Source = {
  host: string;
  connection?: string;
  repo: string; // owner/name
  branch: string; // empty means use default
  directory: string; // repo-relative docs root, no trailing slash
};
export type Snapshot = { branch: string; revision: string; files: string[] };
export type Pull = {
  number: number;
  title: string;
  url: string;
  revision: string;
  draft?: boolean;
  state: string;
  branch: string;
};
export type Commit = {
  revision: string;
  title: string;
  url: string;
  date: string;
  author?: string;
  backstageUser?: string;
};
export type Proposal = {
  path: string;
  revision: string;
  content: string;
  title: string;
  requestId: string;
};
export type DraftPush = {
  number?: number;
  revision: string;
  files: { path: string; content: string; restore?: boolean }[];
  title: string;
  actor: string;
  requestId: string;
};
export interface Provider {
  drafts?(source: Source): Promise<Pull[]>;
  pushDraft?(source: Source, input: DraftPush): Promise<Pull>;
  readyDraft?(source: Source, number: number, revision: string): Promise<Pull>;
  compare?(
    source: Source,
    number: number,
    revision: string,
  ): Promise<Array<{ path: string; patch: string }>>;
  snapshot(source: Source): Promise<Snapshot>;
  read(source: Source, path: string, revision: string): Promise<string>;
  pulls(source: Source): Promise<Pull[]>;
  history(source: Source, path: string): Promise<Commit[]>;
  propose(
    source: Source,
    proposal: Proposal & { actor: string },
  ): Promise<Pull>;
}
