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

export type Reply =
  | {
      kind: 'permission';
      id: string;
      decision: 'once' | 'reject';
      message?: string;
    }
  | {
      kind: 'form';
      id: string;
      answer: Record<string, string | number | boolean | string[]>;
    };

export type Escalation = {
  id: string;
  taskId: string;
  assignmentId: string;
  capyId: string;
  executionId: string;
  category: 'question' | 'permission';
  status: 'assigned' | 'answered' | 'resolved' | 'canceled';
  target: 'human';
  request: PendingRequest;
  answer?: Reply;
  answeredBy?: string;
  createdAt: string;
  version: number;
  events: { status: string; at: string; actor: string }[];
};

/** The Ranch Foreman assigns every new request to a human in the opening transaction. */
export function openEscalation(
  ref: Pick<
    Escalation,
    'id' | 'taskId' | 'assignmentId' | 'capyId' | 'executionId' | 'request'
  >,
  at: string,
): Escalation {
  return {
    ...ref,
    category: ref.request.kind === 'form' ? 'question' : 'permission',
    status: 'assigned',
    target: 'human',
    createdAt: at,
    version: 1,
    events: [
      { status: 'open', actor: ref.capyId, at },
      { status: 'assigned', actor: 'foreman', at },
    ],
  };
}

export function transition(
  item: Escalation,
  status: 'answered' | 'resolved' | 'canceled',
  actor: string,
  at: string,
): Escalation {
  return {
    ...item,
    status,
    version: item.version + 1,
    events: [...item.events, { status, actor, at }],
  };
}

export function validAnswer(request: PendingRequest, reply: Reply): boolean {
  if (request.id !== reply.id || request.kind !== reply.kind) return false;
  if (request.kind === 'permission') return true;
  if (reply.kind !== 'form') return false;
  const values = reply.answer;
  if (
    Object.keys(values).some(
      key => !request.fields.some(f => f.key === key && f.type !== 'external'),
    )
  )
    return false;
  return request.fields.every(f => {
    if (f.type === 'external') return true;
    if (!Object.prototype.hasOwnProperty.call(values, f.key))
      return !f.required;
    const v = values[f.key];
    switch (f.type) {
      case 'boolean':
        return typeof v === 'boolean';
      case 'number':
      case 'integer':
        return (
          typeof v === 'number' &&
          Number.isFinite(v) &&
          (f.type !== 'integer' || Number.isInteger(v)) &&
          (f.minimum === undefined || v >= f.minimum) &&
          (f.maximum === undefined || v <= f.maximum)
        );
      case 'string':
        return (
          typeof v === 'string' &&
          (!f.required || v.trim().length > 0) &&
          (!f.options?.length ||
            f.custom === true ||
            f.options.some(o => o.value === v))
        );
      case 'multiselect':
        return (
          Array.isArray(v) &&
          new Set(v).size === v.length &&
          v.length >= Math.max(f.minItems ?? 0, f.required ? 1 : 0) &&
          (f.maxItems === undefined || v.length <= f.maxItems) &&
          v.every(x => f.custom || f.options.some(o => o.value === x))
        );
      default:
        return false;
    }
  });
}
