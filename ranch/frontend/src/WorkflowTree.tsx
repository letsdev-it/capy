import { type DragEvent, useState } from 'react';
import { Button, Menu, MenuItem } from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import AccountTree from '@material-ui/icons/AccountTree';
import ChevronRight from '@material-ui/icons/ChevronRight';
import ExpandMore from '@material-ui/icons/ExpandMore';
import FolderIcon from '@material-ui/icons/FolderOutlined';
import { Tag } from './RoleTag';
import type { WorkflowFolder, WorkflowList } from './workflowTypes';

export type Picked = { kind: 'workflow' | 'folder'; id: string };

/** A workflow in the list: a published one, a draft of a new one, or both. */
export type Entry = {
  id: string;
  title: string;
  folder: string | null;
  /** Null when it was never published. */
  version: number | null;
  draft: boolean;
};

export function entriesOf({ workflows, drafts = [] }: WorkflowList): Entry[] {
  const isKnown = (id: string) => workflows.some(w => w.id === id);
  return [
    ...workflows.map(({ id, title, version, folder = null }) => ({
      id,
      title,
      version,
      folder,
      draft: drafts.some(d => d.id === id),
    })),
    ...drafts
      .filter(d => !isKnown(d.id))
      .map(({ id, title, folder = null }) => ({
        id,
        title: title || id,
        version: null,
        folder,
        draft: true,
      })),
  ].sort((a, b) => a.title.localeCompare(b.title));
}

const useStyles = makeStyles(theme => ({
  tools: {
    display: 'flex',
    gap: theme.spacing(0.5),
    padding: theme.spacing(0.75, 1),
    borderBottom: `1px solid ${theme.palette.divider}`,
  },
  tree: {
    flex: 1,
    minHeight: 0,
    overflow: 'auto',
    padding: theme.spacing(1, 0),
    '& ul': { listStyle: 'none', margin: 0, padding: 0 },
  },
  over: { background: theme.palette.action.hover },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    width: '100%',
    minHeight: 32,
    padding: theme.spacing(0.25, 1.5, 0.25, 1),
    font: 'inherit',
    fontSize: 13,
    textAlign: 'left',
    color: theme.palette.text.primary,
    background: 'none',
    border: 0,
    borderLeft: '2px solid transparent',
    cursor: 'pointer',
    '& svg': { color: theme.palette.text.secondary, fontSize: 18 },
    '&:hover': { background: theme.palette.action.hover },
    '&:focus-visible': {
      outline: `1px solid ${theme.palette.primary.main}`,
      outlineOffset: -1,
    },
  },
  picked: {
    background: theme.palette.action.selected,
    borderLeftColor: theme.palette.primary.main,
    fontWeight: 600,
  },
  name: {
    flex: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  muted: {
    fontSize: 12,
    fontWeight: 400,
    color: theme.palette.text.secondary,
  },
  toggle: { display: 'flex', margin: '0 -4px 0 0' },
  deleted: { borderTop: `1px solid ${theme.palette.divider}` },
}));

const DRAGGED = 'application/x-capy-workflow';

/** The workflows in their folders, with what can be done to the picked one. */
export function WorkflowTree({
  list,
  picked,
  onPick,
  onNew,
  onEdit,
  onDelete,
  onMove,
  onRestore,
}: {
  list: WorkflowList;
  picked: Picked | null;
  onPick: (picked: Picked) => void;
  onNew: (kind: Picked['kind']) => void;
  onEdit: () => void;
  onDelete: () => void;
  onMove: (what: Picked, folder: string | null) => void;
  onRestore: (id: string) => void;
}) {
  const c = useStyles();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [closed, setClosed] = useState<string[]>([]);
  const [over, setOver] = useState<string | null>(null);
  const [showDeleted, setShowDeleted] = useState(false);
  const { folders = [], deleted = [] } = list;
  const entries = entriesOf(list);
  const isPicked = (kind: Picked['kind'], id: string) =>
    picked?.kind === kind && picked.id === id;
  const undeletable =
    picked?.kind === 'workflow' &&
    list.workflows.some(w => w.id === picked.id && w.canDelete === false);

  const drag = (what: Picked) => ({
    draggable: true,
    onDragStart: (e: DragEvent) => {
      e.stopPropagation();
      e.dataTransfer.setData(DRAGGED, JSON.stringify(what));
      e.dataTransfer.effectAllowed = 'move';
    },
  });
  /** `folder` is null for the top of the list. */
  const drop = (folder: string | null) => ({
    onDragOver: (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setOver(folder ?? 'top');
    },
    onDragLeave: () => setOver(null),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setOver(null);
      const text = e.dataTransfer.getData(DRAGGED);
      const what: Picked | null = text ? JSON.parse(text) : null;
      if (what && what.id !== folder) onMove(what, folder);
    },
  });

  const level = (parent: string | null, depth: number) => {
    const inside = folders.filter(f => f.parent === parent);
    const own = entries.filter(e => e.folder === parent);
    const indent = { paddingLeft: 8 + depth * 18 };
    return (
      <ul>
        {inside.map(({ id, name }: WorkflowFolder) => {
          const isOpen = !closed.includes(id);
          return (
            <li key={id} {...drop(id)}>
              <button
                type="button"
                className={[
                  c.row,
                  isPicked('folder', id) && c.picked,
                  over === id && c.over,
                ]
                  .filter(Boolean)
                  .join(' ')}
                style={indent}
                aria-expanded={isOpen}
                aria-pressed={isPicked('folder', id)}
                onClick={() => {
                  // The first click picks it, another one folds it.
                  if (isPicked('folder', id) || !isOpen)
                    setClosed(
                      isOpen ? [...closed, id] : closed.filter(x => x !== id),
                    );
                  onPick({ kind: 'folder', id });
                }}
                {...drag({ kind: 'folder', id })}
              >
                <span className={c.toggle}>
                  {isOpen ? <ExpandMore /> : <ChevronRight />}
                </span>
                <FolderIcon />
                <span className={c.name}>{name}</span>
                <span className={c.muted}>
                  {entries.filter(e => e.folder === id).length || ''}
                </span>
              </button>
              {isOpen && level(id, depth + 1)}
            </li>
          );
        })}
        {own.map(({ id, title, version, draft }) => (
          <li key={id}>
            <button
              type="button"
              className={`${c.row} ${isPicked('workflow', id) ? c.picked : ''}`}
              style={{ paddingLeft: indent.paddingLeft + 20 }}
              aria-pressed={isPicked('workflow', id)}
              onClick={() => onPick({ kind: 'workflow', id })}
              {...drag({ kind: 'workflow', id })}
            >
              <AccountTree />
              <span className={c.name}>{title}</span>
              {draft && <Tag title="Has changes not published yet">draft</Tag>}
              {version !== null && <span className={c.muted}>v{version}</span>}
            </button>
          </li>
        ))}
      </ul>
    );
  };

  return (
    <>
      <div className={c.tools}>
        <Button
          size="small"
          color="primary"
          onClick={e => setAnchor(e.currentTarget)}
        >
          New
        </Button>
        <Button
          size="small"
          color="primary"
          disabled={!picked}
          onClick={onEdit}
        >
          Edit
        </Button>
        <Button
          size="small"
          color="primary"
          disabled={!picked || undeletable}
          title={
            undeletable
              ? 'Tasks that name no workflow follow this one, so it has to stay'
              : undefined
          }
          onClick={onDelete}
        >
          Delete
        </Button>
        <Menu
          open={!!anchor}
          anchorEl={anchor}
          onClose={() => setAnchor(null)}
          getContentAnchorEl={null}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        >
          {(['workflow', 'folder'] as const).map(kind => (
            <MenuItem
              key={kind}
              dense
              onClick={() => {
                setAnchor(null);
                onNew(kind);
              }}
            >
              {kind === 'workflow' ? 'Workflow' : 'Folder'}
            </MenuItem>
          ))}
        </Menu>
      </div>
      <nav
        aria-label="Workflows"
        className={`${c.tree} ${over === 'top' ? c.over : ''}`}
        {...drop(null)}
      >
        {level(null, 0)}
      </nav>
      {deleted.length > 0 && (
        <div className={c.deleted}>
          <button
            type="button"
            className={c.row}
            aria-expanded={showDeleted}
            onClick={() => setShowDeleted(!showDeleted)}
          >
            <span className={c.toggle}>
              {showDeleted ? <ExpandMore /> : <ChevronRight />}
            </span>
            <span className={`${c.name} ${c.muted}`}>
              Deleted ({deleted.length})
            </span>
          </button>
          {showDeleted &&
            deleted.map(({ id, title }) => (
              <div key={id} className={c.row} style={{ cursor: 'default' }}>
                <span className={`${c.name} ${c.muted}`}>{title}</span>
                <Button
                  size="small"
                  color="primary"
                  aria-label={`Restore ${title}`}
                  onClick={() => onRestore(id)}
                >
                  Restore
                </Button>
              </div>
            ))}
        </div>
      )}
    </>
  );
}
