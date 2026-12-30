import { appendFileSync } from 'node:fs';
import { env, stderr } from 'node:process';

const TITLE = 'Layers (advisory)';

/**
 * Says what is found in a folder that belongs to everybody, and lets the test pass, as the architecture check does (`DESIGN.md`,
 * 架构检查). It stands in the output of the tests, and on GitHub beside the file ("Files changed") and in the summary of the run.
 * `tests/_report.py` does the same for the agent.
 */
export function report(found: { file: string; problem: string }[]) {
  const { GITHUB_ACTIONS, GITHUB_STEP_SUMMARY } = env;
  // Not by the console: what a test that passes says there, vitest keeps from a coding agent
  for (const { file, problem } of found) stderr.write(`${GITHUB_ACTIONS ? `::warning file=${file},title=${TITLE}::${problem}` : `${TITLE} ${problem}`}\n`);
  if (GITHUB_STEP_SUMMARY && found.length) appendFileSync(GITHUB_STEP_SUMMARY, [`### ${TITLE}`, ...found.map(({ problem }) => `- ${problem}`), ''].join('\n'));
}
