import { type CSSProperties, type ReactNode, useMemo, useState } from 'react';
import {
  Controls,
  type Edge,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Panel,
  Position,
  ReactFlow,
} from '@xyflow/react';
import '@xyflow/react/style.css';
import { Dialog, IconButton, Tooltip } from '@material-ui/core';
import Close from '@material-ui/icons/Close';
import OpenInFull from '@material-ui/icons/ZoomOutMap';
import { makeStyles, useTheme } from '@material-ui/core/styles';
import { BlockFace, TRIGGER_LOOK } from './BlockFace';
import { capyDisplayName } from './format';
import { toneColor } from '@letsdev-it/capy-react';
import { currentColor, Way, type WayData } from './Way';
import { layoutWorkflow, START } from './workflowLayout';
import type { Look, TaskWorkflow, WorkflowView } from './workflowTypes';

const useStyles = makeStyles(theme => ({
  large: {
    width: '95vw',
    height: '93vh',
    maxHeight: 'none',
    margin: 0,
    padding: theme.spacing(1, 2, 2),
    '& > :first-child': { flex: 1, minHeight: 0 },
  },
  framed: {
    marginTop: theme.spacing(1),
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: theme.shape.borderRadius,
  },
  canvas: {
    // Part of the page, without a grid or a background of its own. The frame
    // shows that the drawing can be moved inside of it.
    '& .react-flow': {
      background: 'transparent',
      '--xy-edge-stroke': theme.palette.text.secondary,
    },
    '& .react-flow__controls': { boxShadow: 'none' },
    '& .react-flow__controls-button': {
      background: 'transparent',
      border: 0,
      color: theme.palette.text.secondary,
    },
    '& .react-flow__attribution': { background: 'transparent' },
  },
  block: {
    boxSizing: 'border-box',
    width: '100%',
    height: '100%',
    position: 'relative',
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: theme.shape.borderRadius,
    background: 'var(--capy-block)',
    color: theme.palette.text.primary,
    textAlign: 'left',
  },
  terminal: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 999,
    borderWidth: 2,
    fontSize: 13,
    fontWeight: 600,
  },
  start: {
    borderColor: toneColor(theme, 'info'),
    color: toneColor(theme, 'info'),
  },
  done: {
    borderColor: toneColor(theme, 'success'),
    color: toneColor(theme, 'success'),
  },
  failed: {
    borderColor: toneColor(theme, 'danger'),
    color: toneColor(theme, 'danger'),
  },
  canceled: {
    borderColor: toneColor(theme, 'neutral'),
    color: toneColor(theme, 'neutral'),
  },
  trigger: { border: `1px dashed ${theme.palette.text.secondary}` },
  missing: {
    border: `1px dashed ${theme.palette.text.secondary}`,
    opacity: 0.75,
  },
  badge: {
    position: 'absolute',
    // Above the outline of the current block.
    zIndex: 1,
    top: -9,
    right: -9,
    boxSizing: 'border-box',
    minWidth: 20,
    height: 20,
    padding: '0 6px',
    borderRadius: 10,
    fontSize: 11,
    fontWeight: 600,
    lineHeight: '20px',
    textAlign: 'center',
    background: toneColor(theme, 'info'),
    color: theme.palette.getContrastText(toneColor(theme, 'info')),
  },
  visited: { borderColor: theme.palette.text.secondary },
  // Apart from the block, so that it is not taken for the look of an end.
  current: {
    outline: `2px solid ${currentColor(theme)}`,
    outlineOffset: 4,
  },
  waiting: { outlineStyle: 'dashed' },
  handle: { opacity: 0 },
}));

type BlockData = {
  look?: Look;
  typeTitle: string;
  title: string;
  detail: string;
  /** Current, but nobody works on it yet. */
  waiting?: boolean;
  /** The state of the last Capy that worked here. */
  pose?: string;
  trigger: boolean;
  /** Its type is not installed now. */
  missing?: boolean;
  current: boolean;
  visits: number;
};
type TerminalData = {
  title: string;
  look: 'start' | 'done' | 'failed' | 'canceled';
  current: boolean;
  visits: number;
};
/** How often the run has been here; nothing when it has not. */
function Visits({ count }: { count: number }) {
  const c = useStyles();
  return count > 0 ? (
    <span className={c.badge} title={count === 1 ? 'Once' : `${count} times`}>
      {count}
    </span>
  ) : null;
}

function Block({ data }: NodeProps<Node<BlockData>>) {
  const c = useStyles();
  const classes = [
    c.block,
    data.trigger && c.trigger,
    data.missing && c.missing,
    data.visits > 0 && c.visited,
    data.current && c.current,
    data.waiting && c.waiting,
  ];
  return (
    <div
      className={classes.filter(Boolean).join(' ')}
      aria-current={data.current ? 'step' : undefined}
    >
      <Handle type="target" position={Position.Top} className={c.handle} />
      <Visits count={data.visits} />
      <BlockFace
        look={data.look}
        pose={data.pose}
        title={data.title}
        kind={data.typeTitle}
        detail={data.detail}
      />
      <Handle type="source" position={Position.Bottom} className={c.handle} />
    </div>
  );
}

/** Where the workflow starts or ends; the shape sets it apart from steps. */
function Terminal({ data }: NodeProps<Node<TerminalData>>) {
  const c = useStyles();
  const { title, look, current, visits } = data;
  return (
    <div
      className={[c.block, c.terminal, c[look], current && c.current]
        .filter(Boolean)
        .join(' ')}
      aria-current={current ? 'step' : undefined}
    >
      {look !== 'start' && (
        <Handle type="target" position={Position.Top} className={c.handle} />
      )}
      {title}
      <Visits count={visits} />
      {look === 'start' && (
        <Handle type="source" position={Position.Bottom} className={c.handle} />
      )}
    </div>
  );
}

const nodeTypes = { block: Block, terminal: Terminal };
const edgeTypes = { way: Way };

type GraphProps = {
  workflow: WorkflowView;
  current?: string | null;
  /** The current block has no Capy at work yet. */
  waiting?: boolean;
  steps?: TaskWorkflow['steps'];
  visits?: TaskWorkflow['visits'];
  /** The way to mark; `from` is null for the one from the start. */
  taken?: { from: string | null; to: string };
  /** What the drawing lies on; its background shows through. */
  surface?: 'default' | 'paper';
  height: number | string;
  /** Without it the drawing is a part of what is around it. */
  framed?: boolean;
};

function Drawing({
  workflow,
  current,
  waiting = false,
  steps = [],
  visits = {},
  taken,
  surface = 'default',
  height,
  framed = true,
  large = false,
  corner,
}: GraphProps & {
  /** In a window of its own, where scrolling has nothing else to move. */
  large?: boolean;
  corner: ReactNode;
}) {
  const c = useStyles();
  const theme = useTheme();
  const { background } = theme.palette;
  // Blocks have the other background, so that they stand out on either.
  const colors = {
    height,
    '--capy-canvas': background[surface],
    '--capy-block': background[surface === 'paper' ? 'default' : 'paper'],
  } as CSSProperties;
  const layout = useMemo(() => layoutWorkflow(workflow), [workflow]);
  const place = (id: string) => {
    const { x, y, width, height: high } = layout.blocks.get(id)!;
    return { id, position: { x, y }, width, height: high };
  };
  const node = (id: string, data: BlockData) => ({
    ...place(id),
    type: 'block' as const,
    data,
  });
  const terminal = (id: string, data: TerminalData) => ({
    ...place(id),
    type: 'terminal' as const,
    data,
  });
  const nodes = [
    terminal(START, {
      title: 'Start',
      look: 'start',
      current: false,
      visits: 0,
    }),
    ...workflow.triggers.map(({ id, title }) =>
      node(id, {
        look: TRIGGER_LOOK,
        typeTitle: 'Trigger',
        title,
        detail: 'At any step · interrupts',
        trigger: true,
        current: id === current,
        visits: visits[id] ?? 0,
      }),
    ),
    ...workflow.blocks.map(block => {
      const { id, typeTitle } = block;
      if (block.ends) {
        return terminal(id, {
          title: block.title,
          look: block.ends,
          current: id === current,
          visits: visits[id] ?? 0,
        });
      }
      // The last Capy that worked here, if any has.
      const capy = steps.filter(s => s.worker === id && s.capy).at(-1)?.capy;
      const role = block.settings.find(s => s.label === 'Role')?.value;
      // Conditions and prompts call the block by its name, so it is shown.
      const { title } = block;
      const settings = block.settings
        .map(s => s.value)
        .filter(value => value !== title)
        .join(' · ');
      const rounds = block.settings.find(s => s.label === 'Rounds')?.value;
      const named = role && role !== title ? `${title} · ${role}` : title;
      let details = capy ? named : settings;
      if (rounds) {
        details = visits[id]
          ? `Round ${visits[id]} of ${rounds}`
          : `Up to ${rounds} rounds`;
      }
      const idle = waiting && id === current;
      return node(id, {
        look: block.look,
        typeTitle,
        title: capy ? capyDisplayName(capy.name) : title,
        detail: idle ? `Waiting for ${role ?? title}` : details,
        waiting: idle,
        pose: capy?.status ?? 'idle',
        trigger: false,
        missing: block.missing,
        current: id === current,
        visits: visits[id] ?? 0,
      });
    }),
  ];
  const edges = layout.ways.map(({ id, from, to, ...way }): Edge<WayData> => {
    const now = !!taken && (taken.from ?? START) === from && taken.to === to;
    return {
      id,
      source: from,
      target: to,
      type: 'way',
      data: { ...way, ...(now ? { mark: 'taken' as const } : {}) },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        // Of the same size on a thick line.
        markerUnits: 'userSpaceOnUse',
        ...(now ? { color: currentColor(theme) } : {}),
      },
    };
  });
  return (
    <div className={`${c.canvas} ${framed ? c.framed : ''}`} style={colors}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        forceColorMode={theme.palette.type === 'dark' ? 'dark' : 'light'}
        fitView
        fitViewOptions={{ padding: '16px' }}
        minZoom={0.2}
        nodesDraggable={false}
        nodesConnectable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        elementsSelectable={false}
        // The page scrolls; the drawing zooms with its buttons.
        zoomOnScroll={large}
        preventScrolling={large}
      >
        <Controls showInteractive={false} />
        <Panel position="top-right">{corner}</Panel>
      </ReactFlow>
    </div>
  );
}

/**
 * The drawing of a workflow, with the way of a task when there is one. It can
 * be opened in a window over almost the whole page.
 */
export default function WorkflowGraph({
  controls,
  ...drawing
}: GraphProps & {
  /** Shown below the large drawing, e.g. to play the run again. */
  controls?: ReactNode;
}) {
  const c = useStyles();
  const [large, setLarge] = useState(false);
  const { title, version } = drawing.workflow;
  return (
    <>
      <Drawing
        {...drawing}
        corner={
          <Tooltip title="Open large">
            <IconButton
              size="small"
              aria-label="Open the drawing large"
              onClick={() => setLarge(true)}
            >
              <OpenInFull fontSize="small" />
            </IconButton>
          </Tooltip>
        }
      />
      <Dialog
        open={large}
        onClose={() => setLarge(false)}
        maxWidth={false}
        classes={{ paper: c.large }}
        aria-label={`${title}, version ${version}`}
      >
        <Drawing
          {...drawing}
          large
          surface="paper"
          height="100%"
          corner={
            <IconButton
              size="small"
              aria-label="Close the large drawing"
              onClick={() => setLarge(false)}
            >
              <Close fontSize="small" />
            </IconButton>
          }
        />
        {controls}
      </Dialog>
    </>
  );
}
