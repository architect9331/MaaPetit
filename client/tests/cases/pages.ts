/**
 * What the pages do in the cases of `tests/fixtures`: a file here for each task (`tasks/`) and for each record (`records/`),
 * by the name of its case. `taskCases.test.ts` and `recordCases.test.ts` play them all.
 */

/** Whoever is signed in, in every case */
export const ME = 'CN:500000001';

/** A task that a page starts */
export interface TaskPage {
  /** What the page has read before the task is started from it, and reads again when the host says that records were written */
  open?: () => Promise<unknown>;
  /** With everything chosen that can be: `satisfies Required<…Choices>` asks for what is new */
  start: (params: Record<string, unknown>) => Promise<void>;
  /** The most of something that the page sends at once */
  most?: Record<string, number>;
  /** Where nothing goes on to the host: whether all of the report got to the page */
  shows?: (report: Record<string, unknown>) => void;
  /** A page in a browser does not start it */
  desktopOnly?: true;
  /** What the page does not look at */
  ignores?: string[];
  /** What it writes into a report itself */
  adds?: string[];
}

/** A record that the pages change */
export interface RecordPages {
  open: () => Promise<void>;
  /** Each change of the case, up to the limit where there is one, with what the pages take from the answer */
  changes: [change: () => Promise<unknown>, answer: object][];
  /** What they show then, in the same words */
  shown: () => object;
}

/** Some of it, at any depth: the names have to be right, but not all of them need to be there */
export type PartOf<T> = T extends object ? { [Name in keyof T]?: PartOf<T[Name]> } : T;
