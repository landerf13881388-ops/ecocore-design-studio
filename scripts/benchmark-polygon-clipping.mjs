import polygonClipping from 'polygon-clipping';

const PAIRS = 10_000;

function rectangle(x, y, width, height) {
  return [[[
    [x, y],
    [x + width, y],
    [x + width, y + height],
    [x, y + height],
    [x, y],
  ]]];
}

const inputs = Array.from({ length: PAIRS }, (_, index) => {
  const x = (index % 100) * 12;
  const y = Math.floor(index / 100) * 12;
  return [rectangle(x, y, 10, 10), rectangle(x + 3, y + 2, 10, 10)];
});

// Warm up module/JIT cost before measuring the steady-state geometry path.
for (const [left, right] of inputs.slice(0, 100)) {
  polygonClipping.union(left, right);
  polygonClipping.intersection(left, right);
  polygonClipping.difference(left, right);
}

for (const [name, operation] of [
  ['union', (a, b) => polygonClipping.union(a, b)],
  ['intersection', (a, b) => polygonClipping.intersection(a, b)],
  ['difference', (a, b) => polygonClipping.difference(a, b)],
]) {
  const start = performance.now();
  let outputPolygons = 0;
  let outputRings = 0;
  for (const [left, right] of inputs) {
    const output = operation(left, right);
    outputPolygons += output.length;
    outputRings += output.reduce((sum, polygon) => sum + polygon.length, 0);
  }
  const elapsed = performance.now() - start;
  console.log(
    JSON.stringify({
      operation: name,
      pairs: PAIRS,
      inputShapes: PAIRS * 2,
      ms: Number(elapsed.toFixed(2)),
      opsPerSecond: Math.round((PAIRS / elapsed) * 1000),
      outputPolygons,
      outputRings,
    }),
  );
}
