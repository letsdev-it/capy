import { useEffect, useMemo, useRef, useState } from 'react';
import { InputBase } from '@material-ui/core';
import { alpha, makeStyles } from '@material-ui/core/styles';
import ChevronRight from '@material-ui/icons/ChevronRight';
import ExpandMore from '@material-ui/icons/ExpandMore';
import Folder from '@material-ui/icons/Folder';
import FolderOpen from '@material-ui/icons/FolderOpen';
import DescriptionOutlined from '@material-ui/icons/DescriptionOutlined';
import Search from '@material-ui/icons/Search';

const useStyles = makeStyles(theme => ({
  root: { minWidth: 0, padding: '4px 10px 12px' },
  filter: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '4px 8px',
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: 2,
    background: 'var(--paper)',
    marginBottom: 8,
    '&:focus-within': { borderColor: theme.palette.primary.main },
  },
  search: { fontSize: 17, color: theme.palette.text.secondary },
  input: { fontSize: 13, flex: 1, minWidth: 0 },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: 5,
    height: 30,
    paddingRight: 6,
    cursor: 'pointer',
    borderRadius: 2,
    color: theme.palette.text.primary,
    fontSize: 13,
    '&:hover': { background: theme.palette.action.hover },
    '&:focus-visible': {
      outline: `1px solid ${theme.palette.primary.main}`,
      outlineOffset: -1,
    },
  },
  selected: {
    boxShadow: `inset 2px 0 ${theme.palette.primary.main}`,
    color: theme.palette.text.primary,
    fontWeight: 600,
    background: alpha(
      theme.palette.primary.main,
      theme.palette.type === 'dark' ? 0.2 : 0.12,
    ),
    '&:hover': {
      background: alpha(
        theme.palette.primary.main,
        theme.palette.type === 'dark' ? 0.26 : 0.18,
      ),
    },
  },
  modified: {
    width: 7,
    height: 7,
    borderRadius: '50%',
    marginLeft: 'auto',
    flexShrink: 0,
    background: theme.palette.type === 'dark' ? '#fdc069' : '#9a5b00',
  },
  twist: {
    width: 16,
    height: 16,
    flexShrink: 0,
    color: theme.palette.text.secondary,
  },
  folder: {
    fontSize: 17,
    flexShrink: 0,
    color: theme.palette.type === 'dark' ? '#fdc069' : '#9a5b00',
  },
  file: {
    fontSize: 16,
    flexShrink: 0,
    color: theme.palette.primary.main,
  },
  label: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  empty: { fontSize: 13, color: theme.palette.text.secondary, padding: 8 },
}));

type Node = { name: string; path: string; children?: Node[] };
type Row = { node: Node; depth: number; parent?: string };

function buildTree(files: string[]): Node[] {
  const roots: Node[] = [];
  for (const file of [...new Set(files)].sort()) {
    const parts = file.split('/').filter(Boolean);
    let siblings = roots;
    parts.forEach((name, index) => {
      const path = parts.slice(0, index + 1).join('/');
      let node = siblings.find(item => item.path === path);
      if (!node) {
        node = {
          name,
          path,
          ...(index < parts.length - 1 ? { children: [] } : {}),
        };
        siblings.push(node);
      }
      if (node.children) siblings = node.children;
    });
  }
  const sort = (nodes: Node[]) => {
    nodes.sort(
      (a, b) =>
        Number(!!b.children) - Number(!!a.children) ||
        a.name.localeCompare(b.name),
    );
    nodes.forEach(node => {
      if (node.children) sort(node.children);
    });
  };
  sort(roots);
  return roots;
}

export function FileTree({
  files,
  path,
  onSelect,
  modified = [],
}: {
  files: string[];
  path: string;
  onSelect: (path: string) => void;
  modified?: string[];
}) {
  const classes = useStyles();
  const [filter, setFilter] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [focus, setFocus] = useState(path);
  const refs = useRef(new Map<string, HTMLDivElement>());
  useEffect(() => {
    const parts = path.split('/');
    setExpanded(old => {
      const next = new Set(old);
      for (let i = 1; i < parts.length; i++)
        next.add(parts.slice(0, i).join('/'));
      return next;
    });
    setFocus(path);
  }, [path]);
  const query = filter.trim().toLowerCase();
  const tree = useMemo(
    () =>
      buildTree(
        query
          ? files.filter(file => file.toLowerCase().includes(query))
          : files,
      ),
    [files, query],
  );
  const rows: Row[] = [];
  const visit = (nodes: Node[], depth: number, parent?: string) => {
    nodes.forEach(node => {
      rows.push({ node, depth, parent });
      if (node.children && (query || expanded.has(node.path)))
        visit(node.children, depth + 1, node.path);
    });
  };
  visit(tree, 0);
  const tabPath = rows.some(row => row.node.path === focus)
    ? focus
    : rows[0]?.node.path;
  const moveFocus = (target?: string) => {
    if (target) {
      setFocus(target);
      refs.current.get(target)?.focus();
    }
  };
  const toggle = (target: string, open?: boolean) => {
    setExpanded(old => {
      const next = new Set(old);
      if (open ?? !old.has(target)) next.add(target);
      else next.delete(target);
      return next;
    });
  };
  return (
    <div className={classes.root}>
      <div className={classes.filter}>
        <Search className={classes.search} aria-hidden="true" />
        <InputBase
          className={classes.input}
          placeholder="Filter files"
          value={filter}
          inputProps={{ 'aria-label': 'Filter files' }}
          onChange={event => setFilter(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape') setFilter('');
          }}
        />
      </div>
      <div role="tree" aria-label="Files">
        {rows.map(({ node, depth, parent }, index) => {
          const open = !!query || expanded.has(node.path);
          const Twist = open ? ExpandMore : ChevronRight;
          const FolderIcon = open ? FolderOpen : Folder;
          const select = () =>
            node.children ? toggle(node.path) : onSelect(node.path);
          return (
            <div
              key={node.path}
              role="treeitem"
              aria-level={depth + 1}
              aria-expanded={node.children ? open : undefined}
              aria-selected={!node.children ? node.path === path : undefined}
              tabIndex={tabPath === node.path ? 0 : -1}
              ref={element => {
                if (element) refs.current.set(node.path, element);
                else refs.current.delete(node.path);
              }}
              className={`${classes.row} ${
                !node.children && node.path === path ? classes.selected : ''
              }`}
              style={{ paddingLeft: 4 + depth * 14 }}
              title={node.path}
              onFocus={() => setFocus(node.path)}
              onClick={select}
              onKeyDown={event => {
                switch (event.key) {
                  case 'ArrowDown':
                    moveFocus(rows[index + 1]?.node.path);
                    break;
                  case 'ArrowUp':
                    moveFocus(rows[index - 1]?.node.path);
                    break;
                  case 'Home':
                    moveFocus(rows[0]?.node.path);
                    break;
                  case 'End':
                    moveFocus(rows[rows.length - 1]?.node.path);
                    break;
                  case 'ArrowRight':
                    if (node.children) {
                      if (!open) toggle(node.path, true);
                      else moveFocus(node.children[0]?.path);
                    }
                    break;
                  case 'ArrowLeft':
                    if (node.children && open && !query)
                      toggle(node.path, false);
                    else moveFocus(parent);
                    break;
                  case 'Enter':
                  case ' ':
                    select();
                    break;
                  default:
                    return;
                }
                event.preventDefault();
              }}
            >
              {node.children ? (
                <Twist className={classes.twist} />
              ) : (
                <span className={classes.twist} />
              )}
              {node.children ? (
                <FolderIcon className={classes.folder} />
              ) : (
                <DescriptionOutlined className={classes.file} />
              )}
              <span className={classes.label}>{node.name}</span>
              {!node.children && modified.includes(node.path) && (
                <span
                  className={classes.modified}
                  title="Modified"
                  aria-hidden="true"
                />
              )}
            </div>
          );
        })}
      </div>
      {!rows.length && (
        <div className={classes.empty}>
          {query ? 'No matching files' : 'No files'}
        </div>
      )}
    </div>
  );
}
