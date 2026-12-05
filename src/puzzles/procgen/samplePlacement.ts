export function* samplePlacements<Placement>(attempts: number, sample: () => Placement | undefined) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const placement = sample();
    if (placement !== undefined) yield placement;
  }
}

export function samplePlacement<Placement>(attempts: number, sample: () => Placement | undefined) {
  for (const placement of samplePlacements(attempts, sample)) return placement;
}
