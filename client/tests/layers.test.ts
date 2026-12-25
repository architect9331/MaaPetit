import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 料理、图鉴、家具服装和友邻的文件分四层，只能用自己这层和下面的：
 * catalog 物品资料 ← records 账号记录 ← components/items 物品展示 ← features 页面。页面之间不互相引用。
 */
const LAYERS = ['catalog', 'records', 'components/items', 'features'];
/** 不在这四层里、各层都能用的组件：通用控件，和还放在聚合站里的物品图标、物品名 */
const SHARED = ['components/ui/', 'components/ConfirmDialog', 'components/aggregator/aggregatorIcons', 'components/aggregator/aggregatorLocale'];

const layerOf = (file: string) => LAYERS.findIndex((layer) => file.startsWith(`${layer}/`));
const pageOf = (file: string) => file.split('/')[1];

/** 一个文件引用了 src 下的哪些模块（不带扩展名） */
function importsOf(file: string, source: string): string[] {
  return [...source.matchAll(/\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].flatMap(([, name]) => {
    if (name.startsWith('@/')) return [name.slice(2)];
    return name.startsWith('.') ? [path.posix.join(path.posix.dirname(file), name)] : [];
  });
}

function problem(file: string, target: string): string | null {
  const own = layerOf(file);
  const other = layerOf(target);
  if (other > own) return `${file} 引用了上层的 ${target}`;
  if (LAYERS[own] === 'features') return other === own && pageOf(file) !== pageOf(target) ? `${file} 引用了别的页面 ${target}` : null;
  const page = other < 0 && target.startsWith('components/') && !SHARED.some((shared) => target.startsWith(shared));
  return page ? `${file} 引用了页面组件 ${target}` : null;
}

describe('client layers', () => {
  it('are used from the top down only', () => {
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .map((file) => file.replaceAll('\\', '/'))
      .filter((file) => /\.tsx?$/.test(file) && layerOf(file) >= 0);
    for (const layer of LAYERS) expect(files.some((file) => file.startsWith(`${layer}/`)), layer).toBe(true);
    const problems = files.flatMap((file) =>
      importsOf(file, readFileSync(path.join('src', file), 'utf8')).map((target) => problem(file, target)).filter(Boolean));
    expect(problems).toEqual([]);
  });

  it('notices the usual mistakes', () => {
    expect(importsOf('records/a.ts', "import { A } from '@/catalog/x';\nconst b = await import('../features/living/B');"))
      .toEqual(['catalog/x', 'features/living/B']);
    expect(problem('catalog/a.ts', 'records/b')).toBeTruthy();
    expect(problem('components/items/A.tsx', 'features/living/B')).toBeTruthy();
    expect(problem('features/living/A.tsx', 'features/cooking/B')).toBeTruthy();
    expect(problem('records/a.ts', 'components/TaskList')).toBeTruthy();
    expect(problem('features/living/A.tsx', 'components/items/B')).toBeNull();
    expect(problem('components/items/A.tsx', 'components/ui/Modal')).toBeNull();
  });
});
