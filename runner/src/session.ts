/** Session preview and replies, mirrored from the capy plugin's protocol. */

export type FormOption = { value: string; label: string; description?: string };
type FieldBase = { key: string; title?: string; description?: string; required?: boolean };
export type FormField =
  | (FieldBase & { type: 'string'; options?: FormOption[]; custom?: boolean; placeholder?: string; default?: string })
  | (FieldBase & {
      type: 'multiselect';
      options: FormOption[];
      custom?: boolean;
      minItems?: number;
      maxItems?: number;
      default?: string[];
    })
  | (FieldBase & { type: 'boolean'; default?: boolean })
  | (FieldBase & { type: 'number' | 'integer'; minimum?: number; maximum?: number; default?: number })
  | (FieldBase & { type: 'external'; url: string });

export type PendingRequest =
  | { kind: 'permission'; id: string; action: string; resources: string[]; toolCallId?: string; message?: string }
  | { kind: 'form'; id: string; title: string; fields: FormField[] };

export type AssistantPart =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | {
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
  | { kind: 'assistant'; id: string; at: string; parts: AssistantPart[] }
  | { kind: 'shell'; id: string; at: string; command: string; status: string; exit?: number | null; output?: string }
  | { kind: 'note'; id: string; at: string; text: string };

export type SessionHistory = {
  capy: string;
  taskId: string;
  assignmentId: string | null;
  executionId: string | null;
  /** Oldest first. */
  entries: HistoryEntry[];
  pending: PendingRequest[];
  truncated: boolean;
};

/** What an adapter reads from a session. */
export type SessionSnapshot = { entries: HistoryEntry[]; pending: PendingRequest[]; truncated: boolean };

export type Reply =
  | { kind: 'permission'; id: string; decision: 'once' | 'reject'; message?: string }
  | { kind: 'form'; id: string; answer: Record<string, string | number | boolean | string[]> };

/** Centrala → runner. */
export type SessionRequest =
  | { type: 'session.history'; requestId: string; capy: string }
  | { type: 'session.reply'; requestId: string; capy: string; executionId: string; reply: Reply };

/** Runner → centrala, one per request. */
export type SessionResult =
  | { type: 'session.history.result'; requestId: string; ok: true; history: SessionHistory }
  | { type: 'session.reply.result'; requestId: string; ok: true }
  | { type: 'session.history.result' | 'session.reply.result'; requestId: string; ok: false; error: string };
