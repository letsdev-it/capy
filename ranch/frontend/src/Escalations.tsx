import { useId, useState } from 'react';
import {
  discoveryApiRef,
  fetchApiRef,
  useApi,
} from '@backstage/core-plugin-api';
import {
  Button,
  Checkbox,
  FormControlLabel,
  Radio,
  RadioGroup,
  Switch,
  TextField,
  Typography,
} from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import Alert from '@material-ui/lab/Alert';
import { StatusLabel } from '@letsdev-it/capy-react';
import { formatTimestamp, formatWhen } from './format';
import type {
  FormField,
  FormValue,
  PendingRequest,
  Reply,
} from './sessionTypes';
import { MONO, toneColor } from '@letsdev-it/capy-react';
import { useCapyData } from './useCapyData';

type Escalation = {
  id: string;
  taskId: string;
  capyId: string;
  executionId: string;
  category: 'question' | 'permission';
  status: 'assigned' | 'answered' | 'resolved' | 'canceled';
  request: PendingRequest;
  answer?: Reply;
  answeredBy?: string;
  createdAt: string;
  target: 'human';
};

const useStyles = makeStyles(theme => ({
  heading: { fontSize: 13, fontWeight: 600, margin: theme.spacing(0, 0, 0.75) },
  open: {
    borderLeft: `3px solid ${toneColor(theme, 'warning')}`,
    background: theme.palette.action.hover,
    padding: theme.spacing(1.5, 2),
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(1.5),
    '& + &': { marginTop: theme.spacing(1) },
  },
  answered: {
    borderBottom: `1px solid ${theme.palette.divider}`,
    fontSize: 13,
    '& summary': {
      display: 'flex',
      alignItems: 'baseline',
      gap: theme.spacing(1.5),
      padding: theme.spacing(0.75, 0),
      cursor: 'pointer',
      listStyle: 'none',
      '&::-webkit-details-marker': { display: 'none' },
      '&:hover': { background: theme.palette.action.hover },
    },
  },
  answeredBody: { padding: theme.spacing(0.5, 0, 1.5) },
  subject: {
    flex: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  meta: {
    fontSize: 12,
    color: theme.palette.text.secondary,
    fontVariantNumeric: 'tabular-nums',
  },
  actions: { display: 'flex', gap: theme.spacing(1) },
  pre: {
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    margin: 0,
    background: theme.palette.background.default,
    padding: theme.spacing(1),
    fontFamily: MONO,
    fontSize: 12,
  },
}));

function initialValue(field: FormField): FormValue | undefined {
  if (field.type === 'external') return undefined;
  if (field.default !== undefined) return field.default;
  if (field.type === 'multiselect') return [];
  if (field.type === 'boolean') return false;
  return undefined;
}

function isMissing(field: FormField, value: FormValue | undefined) {
  if (field.type === 'external') return false;
  if (field.type === 'multiselect') {
    const count = Array.isArray(value) ? value.length : 0;
    return (
      count < Math.max(field.required ? 1 : 0, field.minItems ?? 0) ||
      (field.maxItems !== undefined && count > field.maxItems)
    );
  }
  if (value === undefined || value === '') return !!field.required;
  if (field.type === 'number' || field.type === 'integer') {
    return (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      (field.type === 'integer' && !Number.isInteger(value)) ||
      (field.minimum !== undefined && value < field.minimum) ||
      (field.maximum !== undefined && value > field.maximum)
    );
  }
  return false;
}

function Field(props: {
  field: FormField;
  value: FormValue | undefined;
  onChange: (value: FormValue | undefined) => void;
}) {
  const { field, value, onChange } = props;
  const fieldId = useId();
  const label = `${field.title ?? field.key}${field.required ? ' *' : ''}`;
  const help = field.description && (
    <Typography variant="caption" color="textSecondary" component="div">
      {field.description}
    </Typography>
  );

  switch (field.type) {
    case 'string': {
      if (!field.options?.length) {
        return (
          <TextField
            id={fieldId}
            label={label}
            helperText={field.description}
            placeholder={field.placeholder}
            value={value ?? ''}
            onChange={e => onChange(e.target.value)}
            multiline
            fullWidth
            variant="outlined"
            size="small"
          />
        );
      }
      const known = field.options.some(o => o.value === value);
      const own = !known && typeof value === 'string' ? value : '';
      return (
        <div>
          <Typography variant="subtitle2">{label}</Typography>
          {help}
          <RadioGroup
            // Typing an own answer clears the chosen option.
            value={known ? value : ''}
            onChange={e => onChange(e.target.value)}
          >
            {field.options.map(o => (
              <FormControlLabel
                key={o.value}
                value={o.value}
                control={<Radio size="small" />}
                label={
                  <Typography variant="body2" component="span">
                    {o.label}
                    {o.description && (
                      <Typography
                        variant="body2"
                        component="span"
                        color="textSecondary"
                      >
                        {` — ${o.description}`}
                      </Typography>
                    )}
                  </Typography>
                }
              />
            ))}
          </RadioGroup>
          {field.custom && (
            <TextField
              id={fieldId}
              label="Own answer"
              value={own}
              onChange={e => onChange(e.target.value)}
              multiline
              fullWidth
              variant="outlined"
              size="small"
            />
          )}
        </div>
      );
    }
    case 'multiselect': {
      const selected = Array.isArray(value) ? value : [];
      const optionValues = field.options.map(o => o.value);
      const own = selected.filter(v => !optionValues.includes(v)).join(', ');
      const toggle = (v: string) =>
        onChange(
          selected.includes(v)
            ? selected.filter(s => s !== v)
            : [...selected, v],
        );
      return (
        <div>
          <Typography variant="subtitle2">{label}</Typography>
          {help}
          {field.options.map(o => (
            <FormControlLabel
              key={o.value}
              control={
                <Checkbox
                  size="small"
                  checked={selected.includes(o.value)}
                  onChange={() => toggle(o.value)}
                />
              }
              label={o.label}
            />
          ))}
          {field.custom && (
            <TextField
              id={fieldId}
              label="Own values (comma separated)"
              value={own}
              onChange={e =>
                onChange([
                  ...selected.filter(v => optionValues.includes(v)),
                  ...e.target.value
                    .split(',')
                    .map(v => v.trim())
                    .filter(Boolean),
                ])
              }
              fullWidth
              variant="outlined"
              size="small"
            />
          )}
        </div>
      );
    }
    case 'boolean':
      return (
        <div>
          <FormControlLabel
            control={
              <Switch
                checked={!!value}
                onChange={e => onChange(e.target.checked)}
              />
            }
            label={label}
          />
          {help}
        </div>
      );
    case 'number':
    case 'integer':
      return (
        <TextField
          id={fieldId}
          label={label}
          helperText={field.description}
          type="number"
          inputProps={{
            min: field.minimum,
            max: field.maximum,
            step: field.type === 'integer' ? 1 : 'any',
          }}
          value={value ?? ''}
          onChange={e =>
            onChange(e.target.value === '' ? undefined : Number(e.target.value))
          }
          variant="outlined"
          size="small"
        />
      );
    case 'external':
      return (
        <div>
          <Typography variant="subtitle2">{label}</Typography>
          {help}
          {/^https?:\/\//i.test(field.url) && (
            <Button
              href={field.url}
              target="_blank"
              rel="noopener noreferrer"
              size="small"
            >
              Open link
            </Button>
          )}
        </div>
      );
    default:
      return null;
  }
}

function PermissionReply(props: {
  request: Extract<PendingRequest, { kind: 'permission' }>;
  onReply: (reply: Reply) => Promise<void>;
}) {
  const { request, onReply } = props;
  const classes = useStyles();
  const messageId = useId();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async (decision: 'once' | 'reject') => {
    setBusy(true);
    try {
      await onReply({
        kind: 'permission',
        id: request.id,
        decision,
        ...(message.trim() ? { message: message.trim() } : {}),
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Typography variant="body2">
        Permission: <b>{request.action}</b>
      </Typography>
      {request.message && (
        <Typography variant="body2">{request.message}</Typography>
      )}
      {request.resources.length > 0 && (
        <pre className={classes.pre}>{request.resources.join('\n')}</pre>
      )}
      <TextField
        id={messageId}
        label="Explanation for the agent (optional)"
        value={message}
        onChange={e => setMessage(e.target.value)}
        multiline
        fullWidth
        variant="outlined"
        size="small"
      />
      <div className={classes.actions}>
        <Button
          disabled={busy}
          variant="contained"
          color="primary"
          size="small"
          onClick={() => send('once')}
        >
          Allow once
        </Button>
        <Button
          disabled={busy}
          variant="outlined"
          size="small"
          onClick={() => send('reject')}
        >
          Reject
        </Button>
      </div>
    </>
  );
}

function FormReply(props: {
  request: Extract<PendingRequest, { kind: 'form' }>;
  onReply: (reply: Reply) => Promise<void>;
}) {
  const { request, onReply } = props;
  const classes = useStyles();
  const [values, setValues] = useState<Record<string, FormValue | undefined>>(
    () => Object.fromEntries(request.fields.map(f => [f.key, initialValue(f)])),
  );
  const [busy, setBusy] = useState(false);
  const missing = request.fields.some(f => isMissing(f, values[f.key]));
  const send = async () => {
    const answer = Object.fromEntries(
      Object.entries(values).filter(
        (entry): entry is [string, FormValue] =>
          entry[1] !== undefined && entry[1] !== '',
      ),
    );
    setBusy(true);
    try {
      await onReply({ kind: 'form', id: request.id, answer });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {/* The only field's own title says more than the form's. */}
      {!(request.fields.length === 1 && request.fields[0].title) && (
        <Typography variant="subtitle2">{request.title}</Typography>
      )}
      {request.fields.map(field => (
        <Field
          key={field.key}
          field={field}
          value={values[field.key]}
          onChange={value => setValues(v => ({ ...v, [field.key]: value }))}
        />
      ))}
      <div className={classes.actions}>
        <Button
          disabled={busy || missing}
          variant="contained"
          color="primary"
          size="small"
          onClick={send}
        >
          Send answer
        </Button>
      </div>
    </>
  );
}

function RequestHistory({
  request,
  answer,
}: {
  request: PendingRequest;
  answer?: Reply;
}) {
  const classes = useStyles();
  if (request.kind === 'permission')
    return (
      <>
        <Typography variant="body2">
          Permission: <b>{request.action}</b>
        </Typography>
        {request.message && (
          <Typography variant="body2">{request.message}</Typography>
        )}
        {request.resources.length > 0 && (
          <pre className={classes.pre}>{request.resources.join('\n')}</pre>
        )}
        {answer?.kind === 'permission' && (
          <Typography variant="body2">
            Answer: {answer.decision === 'once' ? 'Allow once' : 'Reject'}
            {answer.message && ` — ${answer.message}`}
          </Typography>
        )}
      </>
    );
  return (
    <>
      {request.fields.map(field => {
        const value =
          answer?.kind === 'form' ? answer.answer[field.key] : undefined;
        return (
          <div key={field.key}>
            <Typography variant="body2">
              {field.description ?? field.title ?? field.key}
            </Typography>
            {value !== undefined && (
              <Typography variant="body2">
                <b>Answer:</b>{' '}
                {Array.isArray(value) ? value.join(', ') : String(value)}
              </Typography>
            )}
          </div>
        );
      })}
    </>
  );
}

/** One line that tells answered requests apart. */
function subject(request: PendingRequest) {
  if (request.kind === 'permission')
    return [request.action, ...request.resources].join(' ');
  const [first] = request.fields;
  return request.fields.length === 1
    ? first.title ?? request.title
    : request.title;
}

function EscalationItem({
  escalation,
  capyName,
  unavailable,
  onAnswered,
}: {
  escalation: Escalation;
  capyName?: string;
  unavailable: boolean;
  onAnswered: () => void;
}) {
  const classes = useStyles();
  const discovery = useApi(discoveryApiRef);
  const { fetch } = useApi(fetchApiRef);
  const [submitted, setSubmitted] = useState<Reply>();
  const [error, setError] = useState<string>();
  const reply = async (answer: Reply) => {
    setError(undefined);
    try {
      const base = await discovery.getBaseUrl('capy');
      const response = await fetch(
        `${base}/escalations/${encodeURIComponent(escalation.id)}/answer`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(answer),
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => undefined);
        throw new Error(
          body?.error?.message ??
            (typeof body?.error === 'string'
              ? body.error
              : `${response.status} ${response.statusText}`),
        );
      }
      setSubmitted(answer);
      onAnswered();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const status =
    submitted && escalation.status === 'assigned'
      ? 'answered'
      : escalation.status;
  const when = (
    <time
      className={classes.meta}
      dateTime={escalation.createdAt}
      title={formatTimestamp(escalation.createdAt)}
    >
      {formatWhen(escalation.createdAt)}
    </time>
  );
  if (status !== 'assigned')
    return (
      <details className={classes.answered}>
        <summary>
          {when}
          <span className={classes.subject}>
            {capyName && `${capyName}: `}
            {subject(escalation.request)}
          </span>
          <StatusLabel status={status} />
        </summary>
        <div className={classes.answeredBody}>
          <RequestHistory
            request={escalation.request}
            answer={escalation.answer ?? submitted}
          />
          {escalation.answeredBy && (
            <div className={classes.meta}>
              Answered by {escalation.answeredBy}
            </div>
          )}
        </div>
      </details>
    );
  return (
    <div className={classes.open}>
      <div className={classes.meta}>
        {capyName ?? 'This Capy'}{' '}
        {escalation.category === 'permission'
          ? 'asks for permission'
          : 'has a question'}{' '}
        · {when}
      </div>
      {unavailable && <RequestHistory request={escalation.request} />}
      {!unavailable &&
        (escalation.request.kind === 'permission' ? (
          <PermissionReply request={escalation.request} onReply={reply} />
        ) : (
          <FormReply request={escalation.request} onReply={reply} />
        ))}
      {error && <Alert severity="error">{error}</Alert>}
    </div>
  );
}

/**
 * Human decisions for one task or Capy: those still needed first, then the
 * completed ones. Renders nothing while there are none.
 */
export function Escalations({
  taskId,
  capyId,
  capyNames,
  className,
  onAnswered,
}: ({ taskId: string; capyId?: never } | { capyId: string; taskId?: never }) & {
  capyNames?: Map<string, string>;
  className?: string;
  onAnswered?: () => void;
}) {
  const classes = useStyles();
  const params =
    taskId !== undefined
      ? new URLSearchParams({ taskId })
      : new URLSearchParams({ capyId });
  const { value, error, reload } = useCapyData<{ escalations: Escalation[] }>(
    `/escalations?${params}`,
  );
  const escalations = value?.escalations ?? [];
  const open = escalations.filter(e => e.status === 'assigned');
  const completed = escalations.filter(e => e.status !== 'assigned');
  if (!escalations.length && !error) return null;
  return (
    <section aria-label="Escalations" className={className}>
      <h3 className={classes.heading}>
        {open.length ? 'Needs your answer' : 'Questions and permissions'}
      </h3>
      {error && (
        <Alert severity="warning">
          Could not load escalations ({error.message}).
        </Alert>
      )}
      {[...open, ...completed].map(escalation => (
        <EscalationItem
          key={escalation.id}
          escalation={escalation}
          capyName={capyNames?.get(escalation.capyId)}
          unavailable={!!error}
          onAnswered={() => {
            reload();
            onAnswered?.();
          }}
        />
      ))}
    </section>
  );
}
