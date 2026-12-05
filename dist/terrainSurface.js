function clip(polygon, distance) {
  const result = [];
  let previous = polygon.at(-1);
  let before = distance(previous);
  for (const current of polygon) {
    const after = distance(current);
    if ((before < 0) !== (after < 0)) {
      const t = before / (before - after);
      result.push([previous[0] + (current[0] - previous[0]) * t,
        previous[1] + (current[1] - previous[1]) * t]);
    }
    if (after >= 0) result.push(current);
    previous = current;
    before = after;
  }
  return result;
}

// Split a ground overlay on every terrain edge it crosses, including each cell's diagonal.
// Every resulting face then stays a constant distance above its underlying terrain face.
export function partitionSurface(polygon, { origin, step, cells }, visit) {
  const xs = polygon.map((point) => point[0]);
  const zs = polygon.map((point) => point[1]);
  const cell = (value) => Math.floor((value - origin) / step);
  const startX = Math.max(0, cell(Math.min(...xs)));
  const startZ = Math.max(0, cell(Math.min(...zs)));
  const endX = Math.min(cells - 1, cell(Math.max(...xs)));
  const endZ = Math.min(cells - 1, cell(Math.max(...zs)));
  for (let i = startX; i <= endX; i++) {
    const x = origin + i * step;
    let strip = clip(polygon, (p) => p[0] - x);
    if (strip.length < 3) continue;
    strip = clip(strip, (p) => x + step - p[0]);
    if (strip.length < 3) continue;
    for (let j = startZ; j <= endZ; j++) {
      const z = origin + j * step;
      let patch = clip(strip, (p) => p[1] - z);
      if (patch.length < 3) continue;
      patch = clip(patch, (p) => z + step - p[1]);
      if (patch.length < 3) continue;
      const diagonal = (p) => step - (p[0] - x) - (p[1] - z);
      for (const side of [1, -1]) {
        const face = clip(patch, (p) => diagonal(p) * side);
        if (face.length >= 3) visit(face);
      }
    }
  }
}
