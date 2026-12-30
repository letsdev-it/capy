import { useCallback, useEffect, useState } from 'react';
import {
  discoveryApiRef,
  fetchApiRef,
  useApi,
} from '@backstage/core-plugin-api';
import {
  Button,
  Checkbox,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  FormControlLabel,
  MenuItem,
  TextField,
  Typography,
} from '@material-ui/core';
import Alert from '@material-ui/lab/Alert';
import { useSearchParams } from 'react-router-dom';
import {
  Empty,
  Panel,
  StatusLabel,
  useCenterStyles,
} from '@letsdev-it/capy-react';
import { About } from './About';
import { Hosts, usePlanningWorkflows } from '@letsdev-it/capy-ranch';

export type Kind = 'connection' | 'git' | 'source';
export type Field = {
  key: string;
  label: string;
  type:
    | 'text'
    | 'number'
    | 'boolean'
    | 'credential'
    | 'connection'
    /** A Planning workflow. */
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
export type Item = {
  id: string;
  name: string;
  kind: Kind;
  provider: string;
  enabled: boolean;
  version: number;
  config: Record<string, unknown>;
};
type Snapshot = {
  revision: number;
  providers: Provider[];
  items: Item[];
  warnings?: string[];
};
const kinds: { kind: Kind; label: string }[] = [
  { kind: 'connection', label: 'Connections' },
  { kind: 'git', label: 'Git' },
  { kind: 'source', label: 'Sources of goals' },
];
const errorMessage = async (res: Response) => {
  try {
    const body = await res.json();
    return body?.error?.message ?? `${res.status} ${res.statusText}`;
  } catch {
    return `${res.status} ${res.statusText}`;
  }
};

function summary(item: Item) {
  if (item.kind === 'connection')
    return `Credential · ${item.config.credential ?? 'none'} · ID ${item.id}`;
  if (item.kind === 'source')
    return `${[item.config.teams].flat().join(', ')} · label ${
      item.config.label
    } · divided by ${item.config.workflow}`;
  const repos = item.config.repositories;
  return Array.isArray(repos) && repos.length
    ? repos.join(', ')
    : 'All accessible repositories';
}

type Section = Kind | 'hosts' | 'appearance';
const sections: { section: Section; label: string }[] = [
  ...kinds.map(({ kind, label }) => ({ section: kind, label })),
  { section: 'hosts', label: 'Hosts' },
  { section: 'appearance', label: 'Appearance' },
];

export function Settings({
  appearance,
  ranchEnabled = true,
}: {
  appearance?: React.ReactNode;
  ranchEnabled?: boolean;
}) {
  const c = useCenterStyles();
  const [params, setParams] = useSearchParams();
  const availableSections = ranchEnabled
    ? sections
    : sections.filter(
        ({ section }) => section === 'connection' || section === 'appearance',
      );
  const active =
    availableSections.find(s => s.section === params.get('section'))?.section ??
    'connection';
  return (
    <>
      <div
        className={c.row}
        role="tablist"
        aria-label="Settings sections"
        style={{ gap: 4, marginBottom: 16 }}
      >
        {availableSections.map(({ section, label }) => (
          <Button
            key={section}
            size="small"
            variant={active === section ? 'outlined' : 'text'}
            role="tab"
            aria-selected={active === section}
            onClick={() => {
              const next = new URLSearchParams(params);
              next.set('section', section);
              setParams(next);
            }}
          >
            {label}
          </Button>
        ))}
      </div>
      {active === 'appearance' && (
        <Panel title="Capy palette">{appearance}</Panel>
      )}
      {active === 'hosts' && <Hosts />}
      {active !== 'appearance' && active !== 'hosts' && (
        <Integrations key={active} kind={active} />
      )}
      <About />
    </>
  );
}

/** Connections or Git integrations, stored as one versioned document. */
function Integrations({ kind }: { kind: Kind }) {
  const c = useCenterStyles();
  const discovery = useApi(discoveryApiRef);
  const { fetch } = useApi(fetchApiRef);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [editing, setEditing] = useState<Item>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<Item>();
  const edit = (item: Item | undefined) => {
    setNotice('');
    setError('');
    setEditing(item);
  };
  const workflows = usePlanningWorkflows(kind === 'source');
  const load = useCallback(async () => {
    try {
      const base = await discovery.getBaseUrl('capy');
      const res = await fetch(`${base}/settings`);
      if (!res.ok) throw new Error(await errorMessage(res));
      setSnapshot((await res.json()) as Snapshot);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, [discovery, fetch]);
  useEffect(() => {
    load();
  }, [load]);
  const providers = (snapshot?.providers ?? []).filter(p => p.fields[kind]);
  const items = (snapshot?.items ?? []).filter(i => i.kind === kind);
  const api = async (path: string, init?: RequestInit) => {
    const base = await discovery.getBaseUrl('capy');
    const res = await fetch(`${base}${path}`, init);
    if (!res.ok) throw new Error(await errorMessage(res));
    return res;
  };
  const save = async (next: Item[]) => {
    if (!snapshot) return;
    const parsed = next.map(item => {
      const provider = snapshot.providers.find(p => p.id === item.provider);
      const config = { ...item.config };
      for (const field of provider?.fields[item.kind] ?? []) {
        if (field.type === 'list' && typeof config[field.key] === 'string') {
          config[field.key] = (config[field.key] as string)
            .split(',')
            .map(v => v.trim())
            .filter(Boolean);
        }
        if (field.type === 'json' && typeof config[field.key] === 'string') {
          try {
            config[field.key] = JSON.parse(config[field.key] as string);
          } catch {
            throw new Error(`${field.label} must contain valid JSON.`);
          }
        }
        if (
          field.required &&
          (config[field.key] === undefined ||
            config[field.key] === '' ||
            config[field.key] === null)
        ) {
          throw new Error(`${field.label} is required.`);
        }
      }
      return { ...item, config };
    });
    const response = await api('/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: snapshot.revision, items: parsed }),
    });
    setSnapshot(await response.json());
    setDeleting(undefined);
    setEditing(undefined);
    setNotice('Settings saved.');
  };
  const mutate = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const startNew = (provider: Provider) =>
    edit({
      id: '',
      name: '',
      kind,
      provider: provider.id,
      enabled: false,
      version: provider.version,
      config: Object.fromEntries(
        (provider.fields[kind] ?? [])
          .filter(f => f.default !== undefined)
          .map(f => [f.key, f.default]),
      ),
    });
  const providerName = (id: string) =>
    snapshot?.providers.find(p => p.id === id)?.title ?? id;
  const selectedProvider =
    editing && snapshot?.providers.find(p => p.id === editing.provider);
  const connections =
    snapshot?.items.filter(i => i.kind === 'connection') ?? [];
  const patch = (key: string, value: unknown) =>
    setEditing(e => e && { ...e, config: { ...e.config, [key]: value } });
  const renderField = (field: Field) => {
    const value = editing?.config[field.key];
    const common = {
      id: `setting-${field.key}`,
      label: field.label,
      helperText: field.help,
      required: field.required,
      fullWidth: true as const,
      margin: 'normal' as const,
    };
    if (field.type === 'boolean')
      return (
        <FormControlLabel
          key={field.key}
          control={
            <Checkbox
              checked={Boolean(value)}
              onChange={e => patch(field.key, e.target.checked)}
              color="primary"
            />
          }
          label={field.label}
        />
      );
    if (field.type === 'credential') {
      const opts = (selectedProvider?.credentials ?? []).filter(
        x => !field.role || x.role === field.role,
      );
      return (
        <TextField
          {...common}
          select
          value={value ?? ''}
          onChange={e => patch(field.key, e.target.value)}
        >
          <MenuItem value="">None</MenuItem>
          {opts.map(o => (
            <MenuItem key={o.id} value={o.id}>
              {o.label}
            </MenuItem>
          ))}
        </TextField>
      );
    }
    if (field.type === 'planning')
      return (
        <TextField
          {...common}
          select
          value={value ?? ''}
          onChange={e => patch(field.key, e.target.value)}
        >
          {workflows.map(w => (
            <MenuItem key={w.id} value={w.id}>
              {w.title}
            </MenuItem>
          ))}
        </TextField>
      );
    if (field.type === 'connection')
      return (
        <TextField
          {...common}
          select
          value={value ?? ''}
          onChange={e => patch(field.key, e.target.value)}
        >
          <MenuItem value="">Select connection</MenuItem>
          {connections
            .filter(x => {
              if (x.provider !== editing?.provider || x.id === editing.id)
                return false;
              if (!field.role) return true;
              const provider = snapshot?.providers.find(
                p => p.id === x.provider,
              );
              return (provider?.fields.connection ?? [])
                .filter(f => f.type === 'credential')
                .some(f => {
                  const credentialId = x.config[f.key];
                  return provider?.credentials.some(
                    credential =>
                      credential.id === credentialId &&
                      credential.role === field.role,
                  );
                });
            })
            .map(x => (
              <MenuItem key={x.id} value={x.id}>
                {x.name} ({x.id})
              </MenuItem>
            ))}
        </TextField>
      );
    if (field.type === 'json')
      return (
        <TextField
          {...common}
          multiline
          minRows={5}
          value={
            typeof value === 'string'
              ? value
              : JSON.stringify(value ?? {}, null, 2)
          }
          onChange={e => patch(field.key, e.target.value)}
        />
      );
    if (field.type === 'list')
      return (
        <TextField
          {...common}
          value={Array.isArray(value) ? value.join(', ') : value ?? ''}
          onChange={e => patch(field.key, e.target.value)}
        />
      );
    return (
      <TextField
        {...common}
        type={field.type === 'number' ? 'number' : 'text'}
        value={value ?? ''}
        onChange={e =>
          patch(
            field.key,
            field.type === 'number' ? Number(e.target.value) : e.target.value,
          )
        }
      />
    );
  };
  const test = (item: Item) =>
    mutate(async () => {
      const res = await api('/settings/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item),
      });
      const body = await res.json();
      if (!body.ok) throw new Error('Connection test failed.');
      setNotice(`${item.name} · Connection test succeeded.`);
    });
  return (
    <>
      {error && !editing && !deleting && (
        <Alert severity="error" style={{ marginBottom: 16 }}>
          {error}
        </Alert>
      )}
      {notice && !editing && (
        <Alert severity="success" style={{ marginBottom: 16 }}>
          {notice}
        </Alert>
      )}
      {!!snapshot?.warnings?.length && (
        <Alert severity="warning" style={{ marginBottom: 16 }}>
          {snapshot.warnings.map((warning, index) => (
            <div key={index}>{warning}</div>
          ))}
        </Alert>
      )}
      <Panel
        title={kinds.find(k => k.kind === kind)?.label}
        action={
          <Button
            size="small"
            disabled={busy}
            onClick={() => {
              setNotice('');
              load();
            }}
          >
            Refresh settings
          </Button>
        }
      >
        {providers.map(provider => (
          <div key={provider.id} className={c.section}>
            <div className={c.bar} style={{ marginBottom: 8 }}>
              <div>
                <Typography variant="subtitle2" component="h3">
                  {provider.title}
                </Typography>
                <Typography variant="caption" color="textSecondary">
                  {items.filter(i => i.provider === provider.id).length}{' '}
                  configured
                </Typography>
              </div>
              <Button
                size="small"
                color="primary"
                variant="outlined"
                onClick={() => startNew(provider)}
              >
                Add {kind === 'git' ? 'Git integration' : kind}
              </Button>
            </div>
            {items
              .filter(i => i.provider === provider.id)
              .map(item => (
                <div
                  key={item.id}
                  className={c.item}
                  style={{ paddingLeft: 0, paddingRight: 0 }}
                >
                  <div className={c.grow}>
                    <strong>{item.name}</strong>
                    <div className={c.muted}>{summary(item)}</div>
                  </div>
                  <div className={c.row}>
                    <StatusLabel
                      status={item.enabled ? 'Enabled' : 'Disabled'}
                    />
                    {kind === 'connection' && (
                      <Button
                        size="small"
                        onClick={() => test(item)}
                        disabled={busy}
                      >
                        Test connection
                      </Button>
                    )}
                    <Button
                      size="small"
                      onClick={() =>
                        edit({ ...item, config: { ...item.config } })
                      }
                    >
                      Edit
                    </Button>
                    <Button
                      size="small"
                      onClick={() =>
                        mutate(() =>
                          save(
                            snapshot!.items.map(x =>
                              x.id === item.id
                                ? { ...x, enabled: !x.enabled }
                                : x,
                            ),
                          ),
                        )
                      }
                    >
                      {item.enabled ? 'Disable' : 'Enable'}
                    </Button>
                    <Button
                      size="small"
                      color="secondary"
                      disabled={busy}
                      onClick={() => {
                        setError('');
                        setDeleting(item);
                      }}
                    >
                      Delete
                    </Button>
                  </div>
                </div>
              ))}
            {!items.some(i => i.provider === provider.id) && (
              <div className={c.muted}>
                No {kind === 'git' ? 'Git integration' : kind} configured for
                this provider.
              </div>
            )}
          </div>
        ))}
        {!providers.length && (
          <Empty>No providers are available for this section.</Empty>
        )}
      </Panel>
      {items.some(i => !providers.some(p => p.id === i.provider)) && (
        <Panel title="Unavailable providers">
          {items
            .filter(i => !providers.some(p => p.id === i.provider))
            .map(item => (
              <div className={c.item} key={item.id}>
                <div className={c.grow}>
                  <strong>{item.name}</strong>
                  <div className={c.muted}>
                    {item.id} · Provider {item.provider} is not installed for{' '}
                    {kind}.
                  </div>
                </div>
                <StatusLabel status={item.enabled ? 'Enabled' : 'Disabled'} />
              </div>
            ))}
        </Panel>
      )}
      {deleting && (
        <Dialog open onClose={() => setDeleting(undefined)}>
          <DialogTitle>Delete {deleting.name}?</DialogTitle>
          <DialogContent>
            {error && <Alert severity="error">{error}</Alert>}
            This removes the configuration from Capy. Credentials in Backstage
            and task history are preserved.
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setDeleting(undefined)}>Cancel</Button>
            <Button
              disabled={busy}
              color="secondary"
              onClick={() =>
                mutate(() =>
                  save(snapshot!.items.filter(x => x.id !== deleting.id)),
                )
              }
            >
              Delete
            </Button>
          </DialogActions>
        </Dialog>
      )}
      {editing && (
        <Dialog
          open
          fullWidth
          maxWidth="sm"
          onClose={() => !busy && edit(undefined)}
        >
          <DialogTitle>
            {editing.id ? 'Edit' : 'Add'}{' '}
            {kind === 'git' ? 'Git integration' : kind}
          </DialogTitle>
          <DialogContent dividers>
            {error && (
              <Alert severity="error" style={{ marginBottom: 12 }}>
                {error}
              </Alert>
            )}
            {notice && (
              <Alert severity="success" style={{ marginBottom: 12 }}>
                {notice}
              </Alert>
            )}
            <TextField
              label="Name"
              required
              fullWidth
              margin="normal"
              value={editing.name}
              onChange={e =>
                setEditing({
                  ...editing,
                  name: e.target.value,
                })
              }
            />
            <TextField
              label="Provider"
              fullWidth
              margin="normal"
              value={providerName(editing.provider)}
              disabled
            />
            {(selectedProvider?.fields[kind] ?? []).map(field => (
              <div key={field.key}>{renderField(field)}</div>
            ))}
            <FormControlLabel
              control={
                <Checkbox
                  checked={editing.enabled}
                  onChange={e =>
                    setEditing({ ...editing, enabled: e.target.checked })
                  }
                  color="primary"
                />
              }
              label="Enabled"
            />
            <Typography variant="caption" color="textSecondary" display="block">
              Secret values are managed by Backstage credentials and are never
              entered here.
            </Typography>
          </DialogContent>
          <DialogActions>
            <Button disabled={busy} onClick={() => edit(undefined)}>
              Cancel
            </Button>
            <Button
              variant="contained"
              color="primary"
              disabled={busy || !editing.name.trim()}
              onClick={() =>
                mutate(async () => {
                  const next = {
                    ...editing,
                    id: editing.id || `${kind}-${Date.now().toString(36)}`,
                  };
                  await save(
                    snapshot!.items.some(i => i.id === editing.id)
                      ? snapshot!.items.map(i =>
                          i.id === editing.id ? next : i,
                        )
                      : [...snapshot!.items, next],
                  );
                })
              }
            >
              Save
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </>
  );
}
