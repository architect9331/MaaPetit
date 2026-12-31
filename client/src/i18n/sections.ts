/** Texts of a newer page have a file per language, `locales/<page>/<language>.ts`. They are found here, so two new pages never edit the same list. */
const files = import.meta.glob<{ default: Record<string, unknown> }>(['./locales/*/*.ts', '!./locales/{chrome,notifications}/*.ts'], { eager: true });

export function sections(language: string): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(files)
      .filter(([path]) => path.endsWith(`/${language}.ts`))
      .map(([path, file]) => [path.split('/')[2], file.default]),
  );
}
