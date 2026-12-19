import type { CSSProperties } from 'react';

// Transparent WebView2 windows require inset edges. Outer blur leaks into the square corners.
export function islandGlass(resolvedTheme: string, alpha: number, danger: boolean): CSSProperties {
    if (resolvedTheme === 'light') {
      return {
        background: `linear-gradient(155deg, rgba(247, 250, 255, ${alpha.toFixed(2)}), rgba(235, 243, 253, ${(alpha * 0.96).toFixed(2)}))`,
        borderColor: danger ? 'rgba(244, 63, 94, 0.78)' : 'rgba(255, 255, 255, 0.86)',
        boxShadow:
          'inset 0 1px 0 rgba(255, 255, 255, 0.95), inset 0 -1px 0 rgba(148, 163, 184, 0.24)',
      };
    }
    if (resolvedTheme === 'aurora') {
      return {
        background: `linear-gradient(145deg, rgba(20, 26, 54, ${alpha.toFixed(2)}), rgba(26, 20, 56, ${(alpha * 0.96).toFixed(2)}), rgba(12, 36, 54, ${alpha.toFixed(2)}))`,
        borderColor: danger ? 'rgba(251, 113, 133, 0.78)' : 'rgba(165, 180, 252, 0.34)',
        boxShadow:
          'inset 0 1px 0 rgba(255, 255, 255, 0.24), inset 0 -1px 0 rgba(2, 6, 23, 0.35)',
      };
    }
    return {
      background: `linear-gradient(155deg, rgba(16, 24, 40, ${alpha.toFixed(2)}), rgba(11, 18, 31, ${(alpha * 0.97).toFixed(2)}))`,
      borderColor: danger ? 'rgba(251, 113, 133, 0.78)' : 'rgba(255, 255, 255, 0.22)',
      boxShadow:
        'inset 0 1px 0 rgba(255, 255, 255, 0.24), inset 0 -1px 0 rgba(2, 6, 23, 0.42)',
    };
}
