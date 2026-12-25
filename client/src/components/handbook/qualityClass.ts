/** 品质的底色，和游戏里一样：1 普通灰、2 优质蓝、3 珍稀紫、4 特等金、5 奇迹流光 */
export function qualityClass(quality: number): string {
  if (quality === 5) return 'mp-chip-miracle';
  if (quality === 4) return 'mp-chip-gold';
  if (quality === 3) return 'mp-chip-purple';
  if (quality === 2) return 'mp-chip-blue';
  return 'border-border bg-bg-panel text-text-secondary';
}
