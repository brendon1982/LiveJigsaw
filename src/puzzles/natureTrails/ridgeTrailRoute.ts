import { searchRoute } from '../procgen/searchRoute.ts';
import { ridgeNeighbor as nextPoint, ridgeOpposite, ridgePointKey } from './ridgeModules.ts';
import type { RidgeCell, RidgeDirection, RidgePoint } from './ridgeModules.ts';

export type TrailStep = RidgePoint & { slope?: RidgeDirection };
type TrailCell = RidgePoint & RidgeCell;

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
  type Arrival = { landing: Cell; route: TrailStep[] };
  const arrival = (landing: Cell, route: TrailStep[], ramp?: TrailStep): Arrival => {
    const { column, row } = landing;
    return { landing, route: ramp ? [...route, ramp, { column, row }] : [...route, { column, row }] };
  };

  function* moves({ landing, route }: Arrival, cost: number) {
    const visited = (at: RidgePoint) => route.some(step => step.column === at.column && step.row === at.row);
    for (const direction of directions) {
      const next = walkable(nextPoint(landing, direction));
      if (!next || visited(next)) continue;
      if (next.elevation === landing.elevation) yield { state: arrival(next, route), totalCost: cost + 1 };

      // A ramp uses the lower cell and meets a flat landing at each end.
      if (next.ground !== 'grass' || hasNearbySlope(next, find) ||
          route.some(step => step.slope && sharesEdgeOrCorner(step, next))) continue;
      const stagedCrossings = route.filter(step => step.slope && find(step)?.elevation === next.elevation).length;
      if (crossings[next.elevation] + stagedCrossings >= maxCrossingsPerTier) continue;
      const far = walkable(nextPoint(next, direction));
      if (!far || visited(far) || Math.abs(landing.elevation - far.elevation) !== 1 ||
          next.elevation !== Math.min(landing.elevation, far.elevation)) continue;
      const slope = landing.elevation > far.elevation ? direction : ridgeOpposite(direction);
      yield { state: arrival(far, route, { column: next.column, row: next.row, slope }), totalCost: cost + 2 };
    }
  }

  const path = searchRoute(arrival(first, []), {
    key: ({ landing, route }) => {
      // Ramp positions determine clearance and how many crossings remain on each tier.
      const ramps = route.filter(step => step.slope).map(ridgePointKey).sort();
      return JSON.stringify([landing.column, landing.row, ...ramps]);
    },
    isGoal: ({ landing }) => goal(landing),
    moves,
    maxCost: 15,
    maxArrivals: 256,
  });
  return path?.at(-1)?.route;
}
