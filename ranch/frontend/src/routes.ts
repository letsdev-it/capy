import type { Point } from './workflowTypes';

/**
 * Ways between blocks that people have put where they like. They look like
 * those of the layout: from the edge of one block straight to the other, with
 * a bend only where a block stands between them.
 */

export type Box = Point & { width: number; height: number };
export type Route = { id: string; from: Box; to: Box };

/** How far from a block a way goes around it. */
const AROUND = 24;
/** Nothing may come closer to a block than this. */
const NEAR = 8;
/** Between ways that go around the same corner. */
const APART = 10;

const middle = ({ x, y, width, height }: Box): Point => ({
  x: x + width / 2,
  y: y + height / 2,
});

/** Whether a straight line keeps clear of a block. */
export function isClear(a: Point, b: Point, box: Box): boolean {
  let from = 0;
  let to = 1;
  for (const [start, change, low, high] of [
    [a.x, b.x - a.x, box.x - NEAR, box.x + box.width + NEAR],
    [a.y, b.y - a.y, box.y - NEAR, box.y + box.height + NEAR],
  ]) {
    if (change === 0) {
      if (start <= low || start >= high) return true;
    } else {
      const [p, q] = [(low - start) / change, (high - start) / change];
      from = Math.max(from, Math.min(p, q));
      to = Math.min(to, Math.max(p, q));
    }
  }
  return from >= to;
}

/** Where a line from inside of a block towards a point crosses its edge. */
function edgeOf(box: Box, inside: Point, towards: Point): Point {
  const [dx, dy] = [towards.x - inside.x, towards.y - inside.y];
  const part = (start: number, change: number, low: number, high: number) => {
    if (!change) return Infinity;
    return ((change > 0 ? high : low) - start) / change;
  };
  const t = Math.min(
    1,
    part(inside.x, dx, box.x, box.x + box.width),
    part(inside.y, dy, box.y, box.y + box.height),
  );
  return { x: inside.x + dx * t, y: inside.y + dy * t };
}

type Corner = Point & {
  /** Away from the block. */
  outX: number;
  outY: number;
};

export function routeWays(routes: Route[], boxes: Box[]): Map<string, Point[]> {
  const isFree = (a: Point, b: Point, but: Box[] = []) =>
    boxes.every(box => but.includes(box) || isClear(a, b, box));
  const corners: Corner[] = boxes
    .flatMap(b =>
      [-1, 1].flatMap(outX =>
        [-1, 1].map(outY => ({
          x: outX < 0 ? b.x - AROUND : b.x + b.width + AROUND,
          y: outY < 0 ? b.y - AROUND : b.y + b.height + AROUND,
          outX,
          outY,
        })),
      ),
    )
    .filter(p => isFree(p, p));
  const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  const between = corners.map((a, i) =>
    corners.map((b, j) => (i < j && isFree(a, b) ? distance(a, b) : Infinity)),
  );
  const used = new Map<Corner, number>();
  const result = new Map<string, Point[]>();

  // Short ways first, so that they stay closest to the blocks.
  const inOrder = [...routes].sort(
    (a, b) =>
      distance(middle(a.from), middle(a.to)) -
      distance(middle(b.from), middle(b.to)),
  );
  for (const { id, from, to } of inOrder) {
    // Back and forth between two blocks is two ways and not one.
    const back = routes.some(r => r.from === to && r.to === from);
    const aside = back ? 18 : 0;
    const start = { ...middle(from), x: middle(from).x + aside };
    const end = { ...middle(to), x: middle(to).x + aside };

    const through: Corner[] = [];
    if (!isFree(start, end, [from, to])) {
      // The shortest way by the corners of the blocks between them.
      const cost = corners.map(p =>
        isFree(start, p, [from]) ? distance(start, p) : Infinity,
      );
      const before: number[] = corners.map(() => -1);
      const open = new Set(corners.keys());
      while (open.size) {
        const i = [...open].reduce((a, b) => (cost[b] < cost[a] ? b : a));
        if (cost[i] === Infinity) break;
        open.delete(i);
        for (const j of open) {
          const price = cost[i] + between[Math.min(i, j)][Math.max(i, j)];
          if (price < cost[j]) {
            cost[j] = price;
            before[j] = i;
          }
        }
      }
      const last = corners.reduce((best, p, i) => {
        const whole = (k: number) => cost[k] + distance(corners[k], end);
        if (cost[i] === Infinity || !isFree(p, end, [to])) return best;
        return best < 0 || whole(i) < whole(best) ? i : best;
      }, -1);
      for (let i = last; i >= 0; i = before[i]) through.unshift(corners[i]);
    }
    const bends = through.map(corner => {
      const others = used.get(corner) ?? 0;
      used.set(corner, others + 1);
      return {
        x: corner.x + corner.outX * others * APART,
        y: corner.y + corner.outY * others * APART,
      };
    });
    result.set(id, [
      edgeOf(from, start, bends[0] ?? end),
      ...bends,
      edgeOf(to, end, bends.at(-1) ?? start),
    ]);
  }
  return result;
}

/**
 * One soft curve through the points. Half of each part goes to either bend;
 * only so much of a long one when blocks may stand close beside it.
 */
export function softPath(points: Point[], radius = Infinity): string {
  const [first, ...rest] = points;
  let path = `M ${first.x} ${first.y}`;
  rest.forEach((p, i) => {
    const before = points[i];
    const after = rest[i + 1];
    if (!after) {
      path += ` L ${p.x} ${p.y}`;
      return;
    }
    const near = (q: Point) => {
      const length = Math.hypot(q.x - p.x, q.y - p.y);
      const part = length ? Math.min(radius, length / 2) / length : 0;
      return `${p.x + (q.x - p.x) * part} ${p.y + (q.y - p.y) * part}`;
    };
    path += ` L ${near(before)} Q ${p.x} ${p.y} ${near(after)}`;
  });
  return path;
}
