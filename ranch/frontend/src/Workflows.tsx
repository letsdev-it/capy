import { lazy, Suspense, useState } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Paper,
  TextField,
  Typography,
} from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import History from '@material-ui/icons/History';
import Alert from '@material-ui/lab/Alert';
import { useSearchParams } from 'react-router-dom';
import { Errors, usePost } from './boardApi';
import { Empty, TableView, useCenterStyles } from '@letsdev-it/capy-react';
import { free, slug } from './editor/draft';
import { formatWhen } from './format';
import { Tag } from './RoleTag';
import { useCapyData } from './useCapyData';
import type { WorkflowFolder, WorkflowList } from './workflowTypes';
import { WorkflowVersions } from './WorkflowVersions';
import { entriesOf, type Picked, WorkflowTree } from './WorkflowTree';

// The drawing library is loaded only when there is something to draw.
const WorkflowGraph = lazy(() => import('./WorkflowGraph'));
const WorkflowEditor = lazy(() => import('./editor/WorkflowEditor'));

const useStyles = makeStyles(theme => ({
  root: {
    display: 'grid',
    gridTemplateColumns: '280px minmax(0, 1fr)',
    gap: 20,
    // What is left of the window below the tabs.
    height: 'max(420px, calc(100vh - 200px))',
    [theme.breakpoints.down('sm')]: {
      gridTemplateColumns: 'minmax(0, 1fr)',
      gridTemplateRows: 'minmax(180px, 1fr) minmax(360px, 2fr)',
      height: 'auto',
    },
  },
  panel: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    minHeight: 0,
    overflow: 'hidden',
  },
  title: { fontWeight: 600 },
  drawing: { flex: 1, minHeight: 0 },
  scroll: { flex: 1, minHeight: 0, overflow: 'auto' },
}));

const FIELD = { variant: 'outlined', size: 'small', fullWidth: true } as const;

/** Folders by their whole path, but for one and what is in it. */
function pathsOf(folders: WorkflowFolder[], without?: string) {
  const walk = (parent: string | null, above: string): [string, string][] =>
    folders
      .filter(f => f.parent === parent && f.id !== without)
      .flatMap(f => {
        const path = above ? `${above} / ${f.name}` : f.name;
        return [[f.id, path] as [string, string], ...walk(f.id, path)];
      });
  return walk(null, '');
}

type Form = { of: 'workflow' } | { of: 'folder'; folder?: WorkflowFolder };

/** Names a new workflow or a folder and says where it stands. */
function NameForm({
  form,
  list,
  folder: first,
  close,
  done,
}: {
  form: Form;
  list: WorkflowList;
  folder: string | null;
  close: () => void;
  done: (picked: Picked) => void;
}) {
  const post = usePost();
  const known = form.of === 'folder' ? form.folder : undefined;
  const [name, setName] = useState(known?.name ?? '');
  const [folder, setFolder] = useState(known ? known.parent : first);
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<string[]>([]);
  const { folders = [], drafts = [], deleted = [], workflows } = list;
  const [kind, setKind] = useState('');
  const save = async () => {
    setBusy(true);
    let id = known?.id;
    let r;
    if (form.of === 'workflow') {
      // Its id is made of the first title and never changes.
      const taken = [...workflows, ...drafts, ...deleted].map(w => w.id);
      id = free(slug(name), x => taken.includes(x));
      r = await post('/workflows', {
        id,
        title: name.trim(),
        folder,
        ...(kind ? { kind } : {}),
      });
    } else {
      r = await post(`/workflow-folders${known ? `/${known.id}` : ''}`, {
        name: name.trim(),
        parent: folder,
      });
      id ??= r.data?.id;
    }
    setBusy(false);
    setMessages(r.messages);
    if (r.ok) done({ kind: form.of, id: id! });
  };
  const heading = known
    ? 'Edit folder'
    : `New ${form.of === 'folder' ? 'folder' : 'workflow'}`;
  return (
    <Dialog open onClose={close} fullWidth maxWidth="xs">
      <DialogTitle>{heading}</DialogTitle>
      <DialogContent>
        <TextField
          {...FIELD}
          id="workflow-name"
          label="Name"
          value={name}
          onChange={e => setName(e.target.value)}
        />
        {form.of === 'workflow' && (
          <TextField
            {...FIELD}
            select
            id="workflow-kind"
            label="Kind"
            helperText="It cannot be changed later."
            value={kind}
            onChange={e => setKind(e.target.value)}
            style={{ marginTop: 16 }}
            InputLabelProps={{ shrink: true }}
            SelectProps={{ displayEmpty: true }}
          >
            <MenuItem value="">Delivery: does a task</MenuItem>
            <MenuItem value="planning">
              Planning: divides a goal into tasks
            </MenuItem>
          </TextField>
        )}
        <TextField
          {...FIELD}
          select
          id="workflow-folder"
          label={form.of === 'folder' ? 'Inside of' : 'Folder'}
          value={folder ?? ''}
          onChange={e => setFolder(e.target.value || null)}
          style={{ marginTop: 16 }}
          InputLabelProps={{ shrink: true }}
          SelectProps={{ displayEmpty: true }}
        >
          <MenuItem value="">No folder</MenuItem>
          {pathsOf(folders, known?.id).map(([id, path]) => (
            <MenuItem key={id} value={id}>
              {path}
            </MenuItem>
          ))}
        </TextField>
        <Errors messages={messages} />
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>Cancel</Button>
        <Button color="primary" disabled={busy || !name.trim()} onClick={save}>
          {known ? 'Save' : 'Create'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Says what is lost and what is not before something is deleted. */
function DeleteDialog({
  picked,
  list,
  close,
  done,
}: {
  picked: Picked;
  list: WorkflowList;
  close: () => void;
  done: () => void;
}) {
  const post = usePost();
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<string[]>([]);
  const folder = list.folders?.find(f => f.id === picked.id);
  const workflow = list.workflows.find(w => w.id === picked.id);
  const isFolder = picked.kind === 'folder';
  const name = isFolder
    ? folder?.name
    : workflow?.title ?? entriesOf(list).find(e => e.id === picked.id)?.title;
  const open = workflow?.openTasks ?? 0;
  let text =
    'It was never published, so nothing of it stays. This cannot be undone.';
  if (isFolder) text = 'What is in it moves one level up.';
  else if (workflow) {
    text = `New tasks will not be able to use it. ${
      open
        ? `${
            open === 1 ? 'One open task goes' : `${open} open tasks go`
          } on with it. `
        : ''
    }Its versions and the history of tasks stay, and it can be restored.`;
  }
  return (
    <Dialog open onClose={close} fullWidth maxWidth="xs">
      <DialogTitle>Delete “{name}”?</DialogTitle>
      <DialogContent>
        <Typography variant="body2">{text}</Typography>
        <Errors messages={messages} />
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>Cancel</Button>
        <Button
          color="primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const r = await post(
              isFolder
                ? `/workflow-folders/${picked.id}/delete`
                : `/workflows/${picked.id}/delete`,
              {},
            );
            setBusy(false);
            setMessages(r.messages);
            if (r.ok) done();
          }}
        >
          Delete
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** What is picked is in the URL, so links and browser history work. */
function usePicked(list: WorkflowList | undefined) {
  const [params, setParams] = useSearchParams();
  const pick = (next: Picked | null) =>
    setParams(previous => {
      const changed = new URLSearchParams(previous);
      changed.delete('workflow');
      changed.delete('folder');
      if (next) changed.set(next.kind, next.id);
      return changed;
    });
  const entries = list ? entriesOf(list) : [];
  const folder = params.get('folder');
  if (folder && list?.folders?.some(f => f.id === folder))
    return [{ kind: 'folder', id: folder } as Picked, pick] as const;
  const id = params.get('workflow');
  const found =
    entries.find(e => e.id === id) ??
    entries.find(e => e.id === list?.workflows[0]?.id);
  const picked: Picked | null = found
    ? { kind: 'workflow', id: found.id }
    : null;
  return [picked, pick] as const;
}

/** The workflows in folders, and the picked one beside them. */
export function Workflows() {
  const c = useStyles();
  const center = useCenterStyles();
  const post = usePost();
  const {
    value: list,
    error,
    reload,
  } = useCapyData<WorkflowList>('/workflows');
  const [picked, pick] = usePicked(list);
  const [form, setForm] = useState<Form | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [edited, setEdited] = useState<string>();
  const [history, setHistory] = useState(false);
  const [messages, setMessages] = useState<string[]>([]);
  if (!list)
    return error ? (
      <Alert severity="warning">Could not load workflows.</Alert>
    ) : null;

  const { folders = [], drafts = [] } = list;
  const entries = entriesOf(list);
  const folder =
    picked?.kind === 'folder' ? folders.find(f => f.id === picked.id) : null;
  const entry =
    picked?.kind === 'workflow' ? entries.find(e => e.id === picked.id) : null;
  const workflow = list.workflows.find(w => w.id === entry?.id);
  const draft = drafts.find(d => d.id === entry?.id);
  const send = async (path: string, body: object) => {
    const r = await post(path, body);
    setMessages(r.messages);
    reload();
  };
  const move = ({ kind, id }: Picked, to: string | null) => {
    if (kind === 'workflow') {
      send(`/workflows/${id}/move`, { folder: to });
      return;
    }
    const { name } = folders.find(f => f.id === id)!;
    send(`/workflow-folders/${id}`, { name, parent: to });
  };

  return (
    <>
      <Errors messages={messages} />
      <div className={c.root}>
        <Paper variant="outlined" className={c.panel}>
          <WorkflowTree
            list={list}
            picked={picked}
            onPick={pick}
            onNew={of => setForm({ of })}
            onEdit={() => {
              if (folder) setForm({ of: 'folder', folder });
              else setEdited(entry?.id);
            }}
            onDelete={() => setDeleting(true)}
            onMove={move}
            onRestore={id => send(`/workflows/${id}/restore`, {})}
          />
        </Paper>
        <Paper variant="outlined" className={c.panel}>
          <div className={center.panelHead}>
            <div className={center.row}>
              <Typography
                component="h2"
                variant="subtitle1"
                className={c.title}
              >
                {folder?.name ?? entry?.title ?? 'Workflows'}
              </Typography>
              {workflow && <Tag>{`version ${workflow.version}`}</Tag>}
              {workflow && (
                <Tag>
                  {workflow.kind === 'planning' ? 'Planning' : 'Delivery'}
                </Tag>
              )}
              {workflow?.usesRepository && <Tag>repository</Tag>}
            </div>
            <div className={center.row}>
              {draft && (
                <span className={center.muted}>
                  {workflow ? 'Draft' : 'Not published'} · changed{' '}
                  {formatWhen(draft.updatedAt)}
                </span>
              )}
              {workflow && (
                <Button
                  size="small"
                  startIcon={<History />}
                  onClick={() => setHistory(true)}
                >
                  Versions
                </Button>
              )}
            </div>
          </div>
          {workflow && (
            <div className={c.drawing}>
              <Suspense fallback={null}>
                <WorkflowGraph
                  // Another version or place of blocks is fitted anew.
                  key={`${workflow.id}@${workflow.version}/${JSON.stringify(
                    workflow.layout,
                  )}`}
                  workflow={workflow}
                  surface="paper"
                  height="100%"
                  framed={false}
                />
              </Suspense>
            </div>
          )}
          {entry && !workflow && (
            <Empty>
              It has only a draft so far. Tasks can use it once it is published.
            </Empty>
          )}
          {folder && (
            <div className={c.scroll}>
              {entries.some(e => e.folder === folder.id) ? (
                <TableView columns={['Workflow', 'Version', 'Draft']}>
                  {entries
                    .filter(e => e.folder === folder.id)
                    .map(e => (
                      <tr key={e.id}>
                        <td>
                          <button
                            type="button"
                            className={center.action}
                            onClick={() => pick({ kind: 'workflow', id: e.id })}
                          >
                            {e.title}
                          </button>
                        </td>
                        <td>{e.version ?? '—'}</td>
                        <td>{e.draft ? 'Yes' : '—'}</td>
                      </tr>
                    ))}
                </TableView>
              ) : (
                <Empty>
                  Nothing is in this folder yet. Drag a workflow onto it, or
                  make a new one.
                </Empty>
              )}
            </div>
          )}
          {!entry && !folder && <Empty>There are no workflows.</Empty>}
        </Paper>
      </div>
      {form && (
        <NameForm
          form={form}
          list={list}
          folder={folder?.id ?? entry?.folder ?? null}
          close={() => setForm(null)}
          done={next => {
            setForm(null);
            reload();
            pick(next);
            if (next.kind === 'workflow') setEdited(next.id);
          }}
        />
      )}
      {history && workflow && (
        <WorkflowVersions
          id={workflow.id}
          title={workflow.title}
          hasDraft={!!draft}
          draftRevision={async () => draft?.revision ?? 0}
          close={() => setHistory(false)}
          cloned={() => {
            setHistory(false);
            setEdited(workflow.id);
            reload();
          }}
          changed={reload}
        />
      )}
      {deleting && picked && (
        <DeleteDialog
          picked={picked}
          list={list}
          close={() => setDeleting(false)}
          done={() => {
            setDeleting(false);
            pick(null);
            reload();
          }}
        />
      )}
      <Suspense fallback={null}>
        {edited && (
          <WorkflowEditor
            id={edited}
            close={() => {
              setEdited(undefined);
              reload();
            }}
            published={reload}
          />
        )}
      </Suspense>
    </>
  );
}
