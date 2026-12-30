import dagre from '@dagrejs/dagre';
import { type Box, isClear, routeWays } from './routes';
import type { Point, WorkflowView } from './workflowTypes';

export const BLOCK_WIDTH = 220;
export const BLOCK_HEIGHT = 74;
/** The start and the ends are smaller than steps. */
export const TERMINAL = { width: 120, height: 40 };
/** Not a name a block can have. */
export const START = '#start';
const LABEL_HEIGHT = 18;

export type { Point };
export type LaidOutWay = {
  id: string;
  from: string;
  to: string;
  labels: string[];
  points: Point[];
  label: Point;
  /** Led around blocks people have put, and not by the layout. */
  led?: boolean;
};

/**
 * Places the blocks of a workflow from top to bottom. Ways between the same
 * two blocks are drawn as one with all their labels.
 */
export function layoutWorkflow({
  start,
  blocks: steps,
  triggers,
  ways,
  layout,
}: Pick<WorkflowView, 'ways' | 'layout'> & {
  /** Null where a draft does not say yet where it leads. */
  start: string | null;
  blocks: Pick<WorkflowView['blocks'][number], 'id' | 'ends'>[];
  triggers: { id: string; to: string | null }[];
}) {
  // Triggers start from nowhere, as nothing leads to them.
  const step = { width: BLOCK_WIDTH, height: BLOCK_HEIGHT };
  const blocks = [
    { id: START, ...TERMINAL },
    ...steps.map(({ id, ends }) => ({
      id,
      ...(ends ? TERMINAL : step),
    })),
    ...triggers.map(({ id }) => ({ id, ...step })),
  ];
  const graph = new dagre.graphlib.Graph();
  graph.setGraph({ rankdir: 'TB', nodesep: 50, ranksep: 34, edgesep: 24 });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const { id, width, height } of blocks) {
    graph.setNode(id, { width, height });
  }
  const joined = new Map<string, Pick<LaidOutWay, 'from' | 'to' | 'labels'>>();
  const all = [
    { from: START, to: start, label: '' },
    ...ways,
    ...triggers.map(t => ({ from: t.id, to: t.to, label: '' })),
  ];
  for (const { from, to, label } of all) {
    if (!to || !graph.hasNode(to)) continue;
    const key = `${from}>${to}`;
    const way = joined.get(key) ?? { from, to, labels: [] };
    if (label) way.labels.push(label);
    joined.set(key, way);
  }
  for (const { from, to, labels } of joined.values()) {
    graph.setEdge(from, to, {
      // About the width of the text, so that labels keep clear of blocks.
      width: labels.length
        ? Math.max(...labels.map(l => l.length)) * 6.5 + 10
        : 0,
      height: labels.length * LABEL_HEIGHT,
      labelpos: 'c',
    });
  }
  dagre.layout(graph);
  const auto = new Map(
    blocks.map(({ id, width, height }) => {
      const { x, y } = graph.node(id);
      return [id, { x: x - width / 2, y: y - height / 2 }];
    }),
  );
  const placed = new Map(
    blocks.map(({ id, width, height }): [string, Box] => [
      id,
      { ...(layout?.[id] ?? auto.get(id)!), width, height },
    ]),
  );
  const isMoved = (id: string) => {
    const [a, b] = [auto.get(id)!, placed.get(id)!];
    return Math.abs(a.x - b.x) > 1 || Math.abs(a.y - b.y) > 1;
  };
  const moved = blocks.filter(b => isMoved(b.id)).map(b => placed.get(b.id)!);
  // A way goes on as it was arranged until somebody moves one of its ends, or
  // puts something on it.
  const isLed = ({ from, to }: Pick<LaidOutWay, 'from' | 'to'>) => {
    if (!moved.length) return false;
    const { points } = graph.edge(from, to) as { points: Point[] };
    return (
      isMoved(from) ||
      isMoved(to) ||
      points.some((p, i) => i && moved.some(b => !isClear(points[i - 1], p, b)))
    );
  };
  const routes = routeWays(
    [...joined]
      .filter(([, way]) => isLed(way))
      .map(([id, way]) => ({
        id,
        from: placed.get(way.from)!,
        to: placed.get(way.to)!,
      })),
    [...placed.values()],
  );
  return {
    blocks: placed,
    ways: [...joined].map(([id, way]): LaidOutWay => {
      const route = routes.get(id);
      if (route) {
        // On its longest part there is room for a label.
        const parts = route.slice(1).map((p, k) => [route[k], p]);
        const [a, b] = parts.reduce((best, part) => {
          const length = ([p, q]: Point[]) => Math.hypot(p.x - q.x, p.y - q.y);
          return length(part) > length(best) ? part : best;
        });
        const label = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        return { id, ...way, points: route, label, led: true };
      }
      const { points, x, y } = graph.edge(way.from, way.to);
      const middle = points[Math.floor(points.length / 2)];
      return {
        id,
        ...way,
        points,
        label: { x: x ?? middle.x, y: y ?? middle.y },
      };
    }),
    height: graph.graph().height ?? 0,
  };
}
