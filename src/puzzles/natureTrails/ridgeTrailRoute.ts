import { ridgeOpposite, ridgePointKey, ridgeStep } from './ridgeModules.ts';
import type { RidgeCell, RidgeDirection, RidgePoint } from './ridgeModules.ts';

export type TrailStep = RidgePoint & { slope?: RidgeDirection };
type TrailCell = RidgePoint & RidgeCell;

function nextPoint({ column, row }: RidgePoint, direction: RidgeDirection) {
  const step = ridgeStep(direction);
  return { column: column + step.column, row: row + step.row };
}

function sharesEdgeOrCorner(a: RidgePoint, b: RidgePoint) {
  return Math.max(Math.abs(a.column - b.column), Math.abs(a.row - b.row)) === 1;
}

export function hasNearbySlope(at: RidgePoint, find: (at: RidgePoint) => RidgeCell | undefined) {
  for (let row = at.row - 1; row <= at.row + 1; row++) {
    for (let column = at.column - 1; column <= at.column + 1; column++) {
      if ((column !== at.column || row !== at.row) && find({ column, row })?.slope) return true;
    }
  }
  return false;
}

export function findTrailRoute<Cell extends TrailCell>(
  start: RidgePoint, directions: readonly RidgeDirection[],
  walkable: (at: RidgePoint) => Cell | undefined, goal: (cell: Cell) => boolean,
  find: (at: RidgePoint) => RidgeCell | undefined, crossings: readonly number[], maxCrossingsPerTier: number,
) {
  const first = walkable(start);
  if (!first) return;
  const maxLength = 16;
  const maxArrivals = 256;
  type Arrival = { landing: Cell; route: TrailStep[]; id: string };
  const queues = Array.from({ length: maxLength + 1 }, (): Arrival[] => []);
  const bestLengths = new Map<string, number>();
  let arrivals = 0;

  function enqueue(landing: Cell, route: TrailStep[], ramp?: TrailStep) {
    const { column, row } = landing;
    const steps = ramp ? [...route, ramp, { column, row }] : [...route, { column, row }];
    if (steps.length > maxLength || arrivals >= maxArrivals) return;
    // Ramp positions determine clearance and how many crossings remain on each tier.
    const ramps = steps.filter(step => step.slope).map(ridgePointKey).sort();
    const id = JSON.stringify([column, row, ...ramps]);
    if (steps.length >= (bestLengths.get(id) ?? Infinity)) return;
    bestLengths.set(id, steps.length);
    queues[steps.length].push({ landing, route: steps, id });
    arrivals++;
  }

  enqueue(first, []);
  for (const queue of queues) {
    for (const { landing, route, id } of queue) {
      if (route.length !== bestLengths.get(id)) continue;
      if (goal(landing)) return route;
      if (route.length === maxLength) continue;
      const visited = (at: RidgePoint) => route.some(step => step.column === at.column && step.row === at.row);
      for (const direction of directions) {
        const next = walkable(nextPoint(landing, direction));
        if (!next || visited(next)) continue;
        if (next.elevation === landing.elevation) enqueue(next, route);

        // A ramp uses the lower cell and meets a flat landing at each end.
        if (next.ground !== 'grass' || hasNearbySlope(next, find) ||
            route.some(step => step.slope && sharesEdgeOrCorner(step, next))) continue;
        const stagedCrossings = route.filter(step => step.slope && find(step)?.elevation === next.elevation).length;
        if (crossings[next.elevation] + stagedCrossings >= maxCrossingsPerTier) continue;
        const far = walkable(nextPoint(next, direction));
        if (!far || visited(far) || Math.abs(landing.elevation - far.elevation) !== 1 ||
            next.elevation !== Math.min(landing.elevation, far.elevation)) continue;
        const downhill = landing.elevation > far.elevation ? direction : ridgeOpposite(direction);
        enqueue(far, route, { column: next.column, row: next.row, slope: downhill });
      }
    }
  }
}
