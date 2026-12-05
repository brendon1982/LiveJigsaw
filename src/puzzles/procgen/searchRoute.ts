type Move<State> = { state: State; totalCost: number };
type Arrival<State> = { state: State; cost: number; key: string; estimate: number; previous?: Arrival<State> };

type RouteRules<State> = {
  key: (state: State) => string;
  isGoal: (state: State) => boolean;
  moves: (state: State, cost: number) => Iterable<Move<State>>;
  distanceToGoal?: (state: State) => number;
  maxCost?: number;
  maxArrivals?: number;
  equalCostOrder?: 'earliest' | 'latest';
};

export function searchRoute<State>(start: State, {
  key, isGoal, moves, distanceToGoal = () => 0, maxCost = Infinity, maxArrivals = Infinity,
  equalCostOrder = 'earliest',
}: RouteRules<State>): State[] | undefined {
  const frontier: Arrival<State>[] = [];
  const bestCosts = new Map<string, number>();
  let arrivals = 0;

  function enqueue(state: State, cost: number, previous?: Arrival<State>) {
    const id = key(state);
    if (cost > maxCost || cost >= (bestCosts.get(id) ?? Infinity)) return;
    const estimate = cost + distanceToGoal(state);
    // Keep the lowest estimate at the end and preserve each caller's tie order.
    let low = 0;
    let high = frontier.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      const other = frontier[middle].estimate;
      if (estimate > other || (estimate === other && equalCostOrder === 'earliest')) high = middle;
      else low = middle + 1;
    }
    frontier.splice(low, 0, { state, cost, key: id, estimate, previous });
    bestCosts.set(id, cost);
    arrivals++;
  }

  if (maxArrivals <= 0) return;
  enqueue(start, 0);
  while (frontier.length) {
    const arrival = frontier.pop()!;
    if (arrival.cost !== bestCosts.get(arrival.key)) continue;
    if (isGoal(arrival.state)) {
      const route: State[] = [];
      for (let step: Arrival<State> | undefined = arrival; step; step = step.previous) route.push(step.state);
      return route.reverse();
    }
    if (arrivals >= maxArrivals) continue;
    for (const move of moves(arrival.state, arrival.cost)) {
      enqueue(move.state, move.totalCost, arrival);
      if (arrivals >= maxArrivals) break;
    }
  }
}
