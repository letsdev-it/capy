import { type Box, routeWays, softPath } from './routes';

const box = (x: number, y: number): Box => ({ x, y, width: 100, height: 60 });
const crosses = (points: { x: number; y: number }[], b: Box) =>
  points.slice(1).some((p, i) => {
    const q = points[i];
    return Array.from({ length: 201 }, (_, k) => k / 200).some(t => {
      const x = q.x + (p.x - q.x) * t;
      const y = q.y + (p.y - q.y) * t;
      return x > b.x && x < b.x + b.width && y > b.y && y < b.y + b.height;
    });
  });

it('goes straight from edge to edge when nothing is in the way', () => {
  const [a, b, c] = [box(0, 0), box(0, 200), box(400, 200)];
  const routes = routeWays(
    [
      { id: 'down', from: a, to: b },
      { id: 'aslant', from: a, to: c },
    ],
    [a, b, c],
  );
  expect(routes.get('down')).toEqual([
    { x: 50, y: 60 },
    { x: 50, y: 200 },
  ]);
  expect(routes.get('aslant')).toHaveLength(2);
  expect(softPath(routes.get('down')!)).toBe('M 50 60 L 50 200');
});

it('leads around the blocks between its ends', () => {
  const boxes = [box(0, 0), box(20, 120), box(-10, 240), box(0, 360)];
  const [first, , , last] = boxes;
  const routes = routeWays(
    [
      { id: 'down', from: first, to: last },
      { id: 'up', from: last, to: first },
    ],
    boxes,
  );
  for (const points of routes.values()) {
    for (const b of boxes) expect(crosses(points, b)).toBe(false);
  }
  // Two ways, not one drawn twice.
  expect(routes.get('down')).not.toEqual([...routes.get('up')!].reverse());
});

it('keeps ways around the same corner apart', () => {
  const wall = { x: -900, y: 200, width: 1100, height: 60 };
  const boxes = [box(0, 0), box(-150, 0), wall, box(0, 400)];
  const routes = routeWays(
    [0, 1].map(i => ({ id: `${i}`, from: boxes[i], to: boxes[3] })),
    boxes,
  );
  const [a, b] = [...routes.values()];
  expect(crosses(a, wall) || crosses(b, wall)).toBe(false);
  expect(a[1]).not.toEqual(b[1]);
});
