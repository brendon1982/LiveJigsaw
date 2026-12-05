import { searchRoute } from './searchRoute.ts';

type RoadArrival = { id: number; heading: number };
type Neighbor = RoadArrival & { cost: number };

export function findRoute(
  start: number,
  target: number,
  neighbors: (id: number) => Neighbor[],
  distance: (id: number, target: number) => number,
  turnCost: number,
): number[] | undefined {
  const route = searchRoute({ id: start, heading: -1 }, {
    // The cost to leave a tile depends on the direction of arrival.
    key: ({ id, heading }) => id + ':' + heading,
    isGoal: ({ id }) => id === target,
    distanceToGoal: ({ id }) => distance(id, target),
    equalCostOrder: 'latest',
    moves: ({ id, heading }, cost) => neighbors(id).map(({ cost: travelCost, ...next }) => ({
      state: next,
      totalCost: cost + travelCost + (heading !== -1 && heading !== next.heading ? turnCost : 0),
    })),
  });
  return route?.map(({ id }) => id);
}
