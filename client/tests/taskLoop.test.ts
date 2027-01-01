import { expect, it } from 'vitest';
import { insertTask, loopStatus, setLoop, dropInQueue, materializeLoops, restoreLoopRows, moveLoopRows } from '../src/utils/taskLoop';
import { filterTasksForRun } from '../src/tasks/taskRunFilter';
import type { SelectedTask } from '../src/types/interface';

const tasks: SelectedTask[] = ['A','B','C','D'].map(id => ({
  id, taskName: id, enabled: true, expanded: false, optionValues: {},
}));
const rows = setLoop(tasks, tasks.slice(1,3), 'group', 3);
const names = (list: SelectedTask[]) => list.map(t => t.taskName).join('');

it('stores a distinct ID per execution and restores just the indented originals', () => {
  const saved = materializeLoops(rows);
  expect(names(rows)).toBe('ABCD');
  expect(names(saved)).toBe('ABCBCBCD');
  expect(new Set(saved.map(t => t.id)).size).toBe(8);
  expect(restoreLoopRows(JSON.parse(JSON.stringify(saved)))).toEqual(rows);
  expect(filterTasksForRun(rows).map(t => t.id)).toEqual(saved.map(t => t.id));
  expect(names(filterTasksForRun(rows, {singleTaskId:'B'}))).toBe('B');
  expect(names(filterTasksForRun(rows, {startFromTaskId:'C'}))).toBe('CCCD');
});

it('applies edits once, respects run-once and disabled states, and keeps tasks when ungrouped', () => {
  const edited = rows.map(t => t.id === 'B' ? {...t, taskName:'X'} : t);
  expect(names(filterTasksForRun(edited))).toBe('AXCXCXCD');
  expect(names(filterTasksForRun(rows.map(t => ({...t, enabled:t.id !== 'B',runOnce:t.id === 'B'}))))).toBe('ABCCCD');
  expect(names(filterTasksForRun(rows.map(t => ({...t, enabled:t.id !== 'C'}))))).toBe('ABBBD');
  expect(names(filterTasksForRun(setLoop(rows, rows.slice(1,3), 'group', 2)))).toBe('ABCBCD');
  expect(setLoop(rows, rows.slice(1,3), 'group', 1)).toEqual(tasks);
});

it('moves just the dragged task between parents or moves a complete header', () => {
  expect(names(materializeLoops(moveLoopRows(rows, 1, 2)))).toBe('ACBCBCBD');
  const outside = dropInQueue(rows, {taskId:'B'}, {index:3});
  expect(names(materializeLoops(outside))).toBe('ACCCBD');
  const inside = dropInQueue(rows, {taskId:'D'}, {index:2,loop:rows[1].loop});
  expect(names(materializeLoops(inside))).toBe('ABDCBDCBDC');
  const whole = dropInQueue(rows, {loopId:'group'}, {index:4});
  expect(names(materializeLoops(whole))).toBe('ADBCBCBC');
  const second = dropInQueue(rows, {taskId:'D'}, {index:4,loop:{id:'other',rounds:2}});
  const across = dropInQueue(second, {taskId:'C'}, {index:4,loop:second[3].loop});
  expect(names(materializeLoops(across))).toBe('ABBBDCDC');
  expect(dropInQueue(rows, {taskId:'D'}, {index:2})).toBe(rows);
  expect(dropInQueue(rows, {loopId:'group'}, {index:2,loop:rows[1].loop})).toBe(rows);
});

it('rejects invalid rounds and excessive expansion', () => {
  for (const n of [0,2.5,NaN,52]) expect(setLoop(tasks, tasks,'g', n)).toBe(tasks);
  expect(materializeLoops(setLoop(tasks, tasks,'g',51))).toHaveLength(204);
});

it('shows later rounds on the original row', () => {
  expect(loopStatus(rows[1], { B: 'succeeded', 'B~loop2': 'running' })).toBe('running');
  expect(loopStatus(rows[1], { B: 'succeeded', 'B~loop3': 'failed' })).toBe('failed');
});

it('recovers blocks when the web daemon drops unknown fields', () => {
  const two = setLoop(rows, rows.slice(3), 'second', 2);
  const saved = materializeLoops(two).map(({loop, loopSource, ...row}) => row);
  const restored = restoreLoopRows(saved);
  expect(restored.map(t => t.loop?.rounds)).toEqual([undefined, 3, 3, 2]);
  expect(restored[1].loop?.id).toBe(restored[2].loop?.id);
  expect(restored[2].loop?.id).not.toBe(restored[3].loop?.id);
  expect(restoreLoopRows(saved.slice(0, 4))).toHaveLength(4);
  expect(restoreLoopRows([...tasks, ...tasks])).toHaveLength(8);
});

it('inserts tasks into an empty loop, then appends inside it before later tasks', () => {
  const loop = { id: 'new', rounds: 3 };
  const first = insertTask([], tasks[1], loop);
  const withTail = insertTask(first, tasks[3]);
  const next = insertTask(withTail, tasks[2], loop);
  expect(names(next)).toBe('BCD');
  expect(names(materializeLoops(next))).toBe('BCBCBCD');
  expect(next[2].loop).toBeUndefined();
  expect(insertTask(next, tasks[0], {id:'full',rounds:202})).toBe(next);
});
