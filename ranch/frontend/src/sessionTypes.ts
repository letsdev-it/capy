/** Session history and replies as the capy backend serves them. */

export type FormOption = { value: string; label: string; description?: string };

type FieldBase = {
  key: string;
  title?: string;
  description?: string;
  required?: boolean;
};

export type FormField =
  | (FieldBase & {
      type: 'string';
      options?: FormOption[];
      custom?: boolean;
      placeholder?: string;
      default?: string;
    })
  | (FieldBase & {
      type: 'multiselect';
      options: FormOption[];
      custom?: boolean;
      minItems?: number;
      maxItems?: number;
      default?: string[];
    })
  | (FieldBase & { type: 'boolean'; default?: boolean })
  | (FieldBase & {
      type: 'number' | 'integer';
      minimum?: number;
      maximum?: number;
      default?: number;
    })
  | (FieldBase & { type: 'external'; url: string });

export type PendingRequest =
  | {
      kind: 'permission';
      id: string;
      action: string;
      resources: string[];
      toolCallId?: string;
      message?: string;
    }
  | { kind: 'form'; id: string; title: string; fields: FormField[] };

export type ToolPart = {
  type: 'tool';
  id: string;
  name: string;
  status: 'pending' | 'running' | 'completed' | 'error';
  input?: unknown;
  output?: string;
  error?: string;
};

export type HistoryEntry =
  | { kind: 'user'; id: string; at: string; text: string }
  | {
      kind: 'assistant';
      id: string;
      at: string;
      parts: Array<
        | { type: 'text'; text: string }
        | { type: 'reasoning'; text: string }
        | ToolPart
      >;
    }
  | {
      kind: 'shell';
      id: string;
      at: string;
      command: string;
      status: string;
      exit?: number | null;
      output?: string;
    }
  | { kind: 'note'; id: string; at: string; text: string };

export type SessionHistory = {
  /** Stable Capy ID (UUID), as in the wire protocol. */
  capy: string;
  taskId: string;
  executionId: string | null;
  entries: HistoryEntry[];
  pending: PendingRequest[];
  truncated: boolean;
};

export type FormValue = string | number | boolean | string[];

export type Reply =
  | {
      kind: 'permission';
      id: string;
      decision: 'once' | 'reject';
      message?: string;
    }
  | { kind: 'form'; id: string; answer: Record<string, FormValue> };
