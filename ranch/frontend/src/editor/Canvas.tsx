import {
  type CSSProperties,
  type DragEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  type Edge,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Panel,
  Position,
  ReactFlow,
  type ReactFlowInstance,
  useUpdateNodeInternals,
} from '@xyflow/react';
import '@xyflow/react/style.css';
import { makeStyles, useTheme } from '@material-ui/core/styles';
import { BlockFace, MISSING_LOOK, TRIGGER_LOOK } from '../BlockFace';
import { toneColor } from '@letsdev-it/capy-react';
import { Way, type WayData } from '../Way';
import {
  BLOCK_HEIGHT,
  BLOCK_WIDTH,
  layoutWorkflow,
  START,
} from '../workflowLayout';
import type { Layout, Look, Point } from '../workflowTypes';
import { kindOf } from './draft';
import type { BlockKind, Check, Work } from './types';

const useStyles = makeStyles(theme => ({
  canvas: {
    height: '100%',
    outline: 'none',
    background: theme.palette.background.default,
    '& .react-flow': {
      background: 'transparent',
      '--xy-edge-stroke': theme.palette.text.secondary,
      '--xy-edge-stroke-selected': theme.palette.primary.main,
    },
    '& .react-flow__controls': {
      boxShadow: 'none',
      border: `1px solid ${theme.palette.divider}`,
      borderRadius: theme.shape.borderRadius,
      overflow: 'hidden',
    },
    '& .react-flow__controls-button': {
      background: theme.palette.background.paper,
      borderColor: theme.palette.divider,
      color: theme.palette.text.secondary,
    },
    '& .react-flow__attribution': { background: 'transparent' },
    // Ways end anywhere on the edge of a block, as on every drawing.
    '& .react-flow__handle.target': { opacity: 0 },
    '& .react-flow__node:hover, & .react-flow__node.selected': {
      zIndex: '5 !important',
    },
    // As thick on a drawing seen from afar, where they would fade away.
    '& .react-flow__edge-path, & .react-flow__connection-path': {
      vectorEffect: 'non-scaling-stroke',
    },
    '& .react-flow__edge:hover .react-flow__edge-path, & .react-flow__edge.selected .react-flow__edge-path':
      { strokeWidth: '3px !important' },
  },
  block: {
    boxSizing: 'border-box',
    width: '100%',
    height: '100%',
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: theme.shape.borderRadius,
    background: theme.palette.background.paper,
    color: theme.palette.text.primary,
    cursor: 'pointer',
    '&:hover': { borderColor: theme.palette.primary.main },
  },
  pill: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 999,
    borderWidth: 2,
    fontSize: 13,
    fontWeight: 600,
    padding: '0 12px',
  },
  trigger: { border: `1px dashed ${theme.palette.text.secondary}` },
  missing: {
    border: `1px dashed ${theme.palette.text.secondary}`,
    '& > :not($badge)': { opacity: 0.7 },
  },
  selected: {
    borderColor: theme.palette.primary.main,
    boxShadow: `0 0 0 2px ${theme.palette.primary.main}`,
  },
  badge: {
    position: 'absolute',
    zIndex: 1,
    top: -8,
    right: -8,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    fontSize: 11,
    fontWeight: 700,
    lineHeight: '18px',
    textAlign: 'center',
    background: toneColor(theme, 'danger'),
    color: theme.palette.getContrastText(toneColor(theme, 'danger')),
  },
  line: {
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  // The ways out hang below the block, to be drawn from there.
  outputs: {
    position: 'absolute',
    top: '100%',
    left: '50%',
    display: 'flex',
    gap: 4,
    paddingTop: 5,
    transform: 'translateX(-50%)',
  },
  output: {
    '&.react-flow__handle': {
      position: 'relative',
      inset: 'auto',
      transform: 'none',
      width: 'auto',
      minWidth: 0,
      height: 20,
      padding: '0 7px',
      border: `1px solid ${theme.palette.divider}`,
      borderRadius: 10,
      background: theme.palette.background.default,
      color: theme.palette.text.secondary,
      fontSize: 11,
      lineHeight: '18px',
      whiteSpace: 'nowrap',
      cursor: 'crosshair',
      '&:hover': {
        borderColor: theme.palette.primary.main,
        color: theme.palette.primary.main,
      },
    },
  },
  open: {
    '&.react-flow__handle': {
      borderColor: toneColor(theme, 'danger'),
      color: toneColor(theme, 'danger'),
    },
  },
  // One that leads somewhere already, or need not, shows with its block.
  quiet: {
    '.react-flow__node:not(:hover):not(.selected) &': {
      '&.react-flow__handle': { opacity: 0, pointerEvents: 'none' },
    },
  },
}));

type BlockData = {
  /** What it is: a type of block, the start or a trigger. */
  kind: string;
  title: string;
  detail: string;
  look?: Look;
  shape: 'block' | 'end' | 'start' | 'trigger';
  /** Its type is not installed now. */
  missing?: boolean;
  /** The colour of the start and the ends. */
  tone?: Parameters<typeof toneColor>[1];
  /** The id is null for the only way out of the start or a trigger. */
  outputs: { id: string | null; label: string; open: boolean }[];
  problems: string[];
};

function EditorBlock({ id, data, selected }: NodeProps<Node<BlockData>>) {
  const c = useStyles();
  const theme = useTheme();
  const { kind, title, detail, look, shape, outputs, problems, tone } = data;
  // The handles are found again when there are other ways out.
  const refresh = useUpdateNodeInternals();
  const ways = outputs.map(o => o.id).join();
  useEffect(() => {
    refresh(id);
  }, [refresh, id, ways]);
  const pill = shape === 'end' || shape === 'start';
  const shown = title || 'No name';
  const color = tone && toneColor(theme, tone);
  return (
    <div
      className={[
        c.block,
        pill && c.pill,
        shape === 'trigger' && c.trigger,
        data.missing && c.missing,
        selected && c.selected,
      ]
        .filter(Boolean)
        .join(' ')}
      style={pill ? { borderColor: color, color } : undefined}
    >
      {(shape === 'block' || shape === 'end') && (
        <Handle type="target" position={Position.Top} />
      )}
      {problems.length > 0 && (
        <span className={c.badge} title={problems.join('\n')}>
          {problems.length}
        </span>
      )}
      {pill ? (
        <span className={c.line}>{shown}</span>
      ) : (
        <BlockFace look={look} title={shown} kind={kind} detail={detail} />
      )}
      {outputs.length > 0 && (
        <div className={c.outputs}>
          {outputs.map(output => (
            <Handle
              key={output.id}
              type="source"
              id={output.id}
              position={Position.Bottom}
              className={`${c.output} ${output.open ? c.open : c.quiet}`}
              title="Drag to the block it leads to"
            >
              {output.label || 'Next'}
            </Handle>
          ))}
        </div>
      )}
    </div>
  );
}
const nodeTypes = { block: EditorBlock };
const edgeTypes = { way: Way };
const FIT = { padding: '32px', maxZoom: 1 } as const;
const ENDS = {
  done: 'success',
  failed: 'danger',
  canceled: 'neutral',
} as const;

/** The drawing as every other one, of what there is of the draft so far. */
export function drawingOf(
  { draft, layout }: Work,
  check: Check,
  kinds: BlockKind[],
) {
  const blocks = Object.entries(draft.blocks);
  return layoutWorkflow({
    start: draft.start,
    blocks: blocks.map(([id, block]) => ({
      id,
      ends: kindOf(kinds, block)?.ends ? 'done' : null,
    })),
    triggers: draft.triggers,
    // A way the block no longer has stays until people lead it anew.
    ways: blocks.flatMap(([from, { next }]) => {
      const outputs = check.blocks[from]?.outputs ?? [];
      return Object.entries(next).map(([output, to]) => ({
        from,
        output,
        label: outputs.find(o => o.id === output)?.label ?? output,
        to,
      }));
    }),
    layout,
  });
}

export const placesOf = (drawing: ReturnType<typeof drawingOf>): Layout =>
  Object.fromEntries(
    [...drawing.blocks].map(([id, { x, y }]) => [id, { x, y }]),
  );

export function Canvas({
  work,
  check,
  kinds,
  selected,
  onSelect,
  onMove,
  onConnect,
  onRemove,
  onDrop,
  corner,
}: {
  work: Work;
  check: Check;
  kinds: BlockKind[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  onMove: (id: string, to: Point) => void;
  /** `to` is null to take a way off. */
  onConnect: (
    from: string,
    output: string | null | undefined,
    to: string | null,
  ) => void;
  onRemove: (id: string) => void;
  /** Something was dropped on the drawing at this place. */
  onDrop: (event: DragEvent, at: Point) => void;
  corner: ReactNode;
}) {
  const c = useStyles();
  const theme = useTheme();
  const { draft } = work;
  const [dragged, setDragged] = useState<{ id: string; at: Point } | null>(
    null,
  );
  // While a block is dragged, its ways follow it.
  const drawing = useMemo(() => {
    if (!dragged) return drawingOf(work, check, kinds);
    const places = placesOf(drawingOf(work, check, kinds));
    return drawingOf(
      { ...work, layout: { ...places, [dragged.id]: dragged.at } },
      check,
      kinds,
    );
  }, [work, check, kinds, dragged]);
  const [edge, setEdge] = useState<string | null>(null);
  // A new block may stand outside of what is on the screen.
  const instance = useRef<ReactFlowInstance<Node<BlockData>, Edge<WayData>>>();
  // Clicks on the drawing do not move the focus there, and keys need it.
  const canvas = useRef<HTMLDivElement>(null);
  // It gets higher once its ways out are known.
  const count = Object.keys(draft.blocks).reduce(
    (sum, id) => sum + (check.blocks[id] ? 2 : 1),
    0,
  );
  const before = useRef(count);
  const dropped = useRef(0);
  useEffect(() => {
    const grew = count > before.current;
    before.current = count;
    // What people dropped is where they look already.
    if (!grew || Date.now() - dropped.current < 2000) return undefined;
    // Its size is known only after it was drawn.
    const timer = setTimeout(() => instance.current?.fitView(FIT), 100);
    return () => clearTimeout(timer);
  }, [count]);
  // Arranged anew, everything may stand somewhere else.
  const arranged = Object.keys(work.layout).length === 0;
  const wasArranged = useRef(arranged);
  useEffect(() => {
    const now = arranged && !wasArranged.current;
    wasArranged.current = arranged;
    if (!now) return undefined;
    const timer = setTimeout(() => instance.current?.fitView(FIT), 100);
    return () => clearTimeout(timer);
  }, [arranged]);
  const problemsOf = (id: string) =>
    check.problems.filter(p => p.block === id).map(p => p.message);

  const node = (id: string, data: BlockData): Node<BlockData> => {
    const { x, y, width, height } = drawing.blocks.get(id)!;
    return {
      id,
      type: 'block',
      position: { x, y },
      width,
      height,
      selected: id === selected,
      data,
    };
  };
  const nodes = [
    node(START, {
      kind: 'Start',
      title: 'Start',
      detail: '',
      shape: 'start',
      tone: 'info',
      outputs: [{ id: null, label: 'First', open: !draft.start }],
      problems:
        !draft.start && Object.keys(draft.blocks).length > 0
          ? ['leads nowhere']
          : [],
    }),
    ...draft.triggers.map(({ id, on, to }) =>
      node(id, {
        kind: 'Trigger',
        title: kinds.flatMap(k => k.events).find(e => e.on === on)?.label ?? on,
        detail: 'At any step · interrupts',
        look: TRIGGER_LOOK,
        shape: 'trigger',
        outputs: [{ id: null, label: 'Leads to', open: !to }],
        problems: problemsOf(id),
      }),
    ),
    ...Object.entries(draft.blocks).map(([id, block]) => {
      const kind = kindOf(kinds, block);
      const known = check.blocks[id];
      const outputs = known?.outputs ?? [];
      return node(id, {
        kind: kind?.title ?? 'Missing block',
        missing: !kind,
        title: block.title,
        detail: (known?.settings ?? [])
          .map(s => s.value)
          .filter(value => value && value !== block.title)
          .join(' · '),
        look: kind ? kind.look : MISSING_LOOK,
        shape: kind?.ends ? 'end' : 'block',
        tone: known?.ends ? ENDS[known.ends] : 'neutral',
        outputs: outputs.map(o => ({
          id: o.id,
          label: o.label,
          open: o.required && !block.next[o.id],
        })),
        problems: problemsOf(id),
      });
    }),
  ];

  /** Whether the end takes what the way brings. */
  const fits = (from: string, output: string | null, to: string) => {
    const known = check.blocks[from]?.outputs;
    if (output && known && !known.some(o => o.id === output)) return false;
    const gives = output ? known?.find(o => o.id === output)?.gives : 'result';
    const takes = check.blocks[to]?.takes;
    return !gives || !takes || gives === takes;
  };
  /** The ways out that one line stands for; one without a name is null. */
  const outputsOf = (from: string, to: string): (string | null)[] => {
    const block = draft.blocks[from];
    if (!block) return [null];
    return Object.keys(block.next).filter(o => block.next[o] === to);
  };
  // A way that does not fit stays, in red, with its reason among the problems.
  const markOf = (from: string, to: string): WayData['mark'] => {
    if (outputsOf(from, to).some(o => !fits(from, o, to))) return 'wrong';
    return selected && [from, to].includes(selected) ? 'picked' : undefined;
  };
  const edges = drawing.ways.map(
    ({ id, from, to, ...way }): Edge<WayData> => ({
      id,
      source: from,
      target: to,
      type: 'way',
      selected: id === edge,
      interactionWidth: 20,
      markerEnd: { type: MarkerType.ArrowClosed },
      data: { ...way, mark: markOf(from, to) },
    }),
  );

  const remove = () => {
    const found = edges.find(e => e.id === edge);
    if (found) {
      outputsOf(found.source, found.target).forEach(output =>
        onConnect(found.source, output, null),
      );
      setEdge(null);
    } else if (selected && selected !== START) {
      onRemove(selected);
    }
  };

  return (
    // Only for keys pressed on the drawing, not in the settings beside it.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      ref={canvas}
      tabIndex={-1}
      className={c.canvas}
      style={
        { '--capy-canvas': theme.palette.background.default } as CSSProperties
      }
      onDragOver={e => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDrop={e => {
        const at = instance.current?.screenToFlowPosition({
          x: e.clientX,
          y: e.clientY,
        });
        // The middle of its head comes to where the pointer is.
        dropped.current = Date.now();
        if (at)
          onDrop(e, { x: at.x - BLOCK_WIDTH / 2, y: at.y - BLOCK_HEIGHT / 2 });
      }}
      onKeyDown={e => {
        if (e.key === 'Delete' || e.key === 'Backspace') remove();
      }}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        forceColorMode={theme.palette.type === 'dark' ? 'dark' : 'light'}
        fitView
        fitViewOptions={FIT}
        onInit={flow => {
          instance.current = flow;
        }}
        minZoom={0.2}
        // Otherwise ways of the selected block lie over its handles.
        zIndexMode="manual"
        deleteKeyCode={null}
        selectionKeyCode={null}
        multiSelectionKeyCode={null}
        onNodeClick={(_, { id }) => {
          setEdge(null);
          onSelect(id);
          canvas.current?.focus({ preventScroll: true });
        }}
        onEdgeClick={(_, { id }) => {
          setEdge(id);
          onSelect(null);
          canvas.current?.focus({ preventScroll: true });
        }}
        onPaneClick={() => {
          setEdge(null);
          onSelect(null);
        }}
        onNodeDrag={(_, { id, position }) => setDragged({ id, at: position })}
        onNodeDragStop={(_, { id, position }) => {
          setDragged(null);
          onMove(id, position);
        }}
        connectionRadius={30}
        connectionLineStyle={{
          stroke: theme.palette.primary.main,
          strokeWidth: 2.5,
        }}
        onConnectEnd={(e, { isValid, fromHandle }) => {
          // Anywhere on a block will do; nobody has to hit its handle.
          if (isValid || !fromHandle || fromHandle.type !== 'source') return;
          const { clientX, clientY } = 'touches' in e ? e.changedTouches[0] : e;
          const to = document
            .elementFromPoint(clientX, clientY)
            ?.closest('.react-flow__node')
            ?.getAttribute('data-id');
          if (to && to in draft.blocks && to !== fromHandle.nodeId)
            onConnect(fromHandle.nodeId, fromHandle.id, to);
        }}
        onConnect={({ source, sourceHandle, target }) =>
          onConnect(source, sourceHandle, target)
        }
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={20}
          bgColor="transparent"
          size={1.5}
          color={theme.palette.divider}
        />
        <Controls showInteractive={false} />
        <Panel position="top-left">{corner}</Panel>
      </ReactFlow>
    </div>
  );
}
