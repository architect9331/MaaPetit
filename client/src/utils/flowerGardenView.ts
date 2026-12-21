export function columnLabel(index: number): string {
  let label = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    label = String.fromCharCode(65 + (n - 1) % 26) + label;
  }
  return label;
}

export function gardenHistogram(
  cells: readonly unknown[],
  obstacles: readonly boolean[],
  results: readonly { targetJudgments: number }[],
) {
  const bins = new Map<number, number>();
  cells.forEach((cell, index) => {
    if (!cell || obstacles[index]) return;
    const checks = results[index].targetJudgments;
    bins.set(checks, (bins.get(checks) ?? 0) + 1);
  });
  return Array.from(bins, ([checks, count]) => ({ checks, count })).sort((a, b) => a.checks - b.checks);
}

const heatScale = ['#fff0c3', '#ffd57f', '#ffb75b', '#f58c4b', '#dc633b', '#af3940', '#82274a'];

export function heatColor(checks: number, max: number) {
  const level = Math.round((checks / Math.max(1, max)) * (heatScale.length - 1));
  return { background: heatScale[level], color: level >= 4 ? '#fff' : '#422015' };
}
