import type { TaskRunStatus } from '@/stores/types';
import type { SavedTask } from '@/types/config';
import type { SelectedTask } from '@/types/interface';

export const MAX_LOOP_COPIES = 200;
export const maxRounds = (size: number) => 1 + Math.floor(MAX_LOOP_COPIES / Math.max(1, size));

function validRounds(rounds: number, size: number) {
  return Number.isInteger(rounds) && rounds >= 2 && rounds <= maxRounds(size);
}

export type LoopTarget = NonNullable<SelectedTask['loop']>;

export function insertTask(tasks: SelectedTask[], task: SelectedTask, target?: LoopTarget) {
  if (!target) return [...tasks, task];
  const members = tasks.filter(t => t.loop?.id === target.id);
  const loop = members[0]?.loop ?? target;
  if (!validRounds(loop.rounds, members.length + 1)) return tasks;
  const at = members.length ? tasks.indexOf(members[members.length - 1]) + 1 : tasks.length;
  return [...tasks.slice(0, at), { ...task, loop }, ...tasks.slice(at)];
}

export type DropSlot = { index: number; loop?: LoopTarget };
export type DragSource = { taskId: string } | { loopId: string };

// A slot is a boundary in the original queue. At the edge of a loop, the
// same boundary can mean either "last child" or "next top-level task".
export function dropInQueue(tasks: SelectedTask[], source: DragSource, slot: DropSlot) {
  const { index, loop } = slot;
  if (!Number.isInteger(index) || index < 0 || index > tasks.length) return tasks;
  const whole = 'loopId' in source;
  if (whole && loop) return tasks;
  const moving = tasks.filter(t => whole ? t.loop?.id === source.loopId : t.id === source.taskId);
  if (!moving.length) return tasks;
  const removed = new Set(moving);
  const rest = tasks.filter(t => !removed.has(t));
  const at = index - tasks.slice(0, index).filter(t => removed.has(t)).length;
  const left = rest[at - 1]?.loop?.id;
  const right = rest[at]?.loop?.id;
  if (left && left === right && left !== loop?.id) return tasks;
  if (loop) {
    const members = rest.filter(t => t.loop?.id === loop.id);
    if (members.length && left !== loop.id && right !== loop.id) return tasks;
    if (!validRounds(loop.rounds, members.length + 1)) return tasks;
  }
  const rows = whole ? moving : [{ ...moving[0], loop }];
  return [...rest.slice(0, at), ...rows, ...rest.slice(at)];
}

export function groupRows<T extends Pick<SelectedTask, 'loop'>>(tasks: readonly T[]) {
  const groups: T[][] = [];
  for (const task of tasks) {
    const prev = groups[groups.length - 1];
    if (task.loop?.id && prev && prev[0].loop?.id === task.loop.id) prev.push(task);
    else groups.push([task]);
  }
  return groups;
}

// Saved groups must be contiguous and agree on one repeat count.
export function validLoopGroups(tasks: readonly Pick<SelectedTask, 'loop'>[]) {
  const seen = new Set<string>();
  for (const rows of groupRows(tasks)) {
    const loop = rows[0].loop;
    if (!loop) continue;
    const { id, rounds } = loop;
    if (!id || seen.has(id) || !validRounds(rounds, rows.length)) return false;
    if (rows.some(row => row.loop?.rounds !== rounds)) return false;
    seen.add(id);
  }
  return true;
}

export function setLoop(tasks: SelectedTask[], rows: SelectedTask[], id: string, rounds: number) {
  if (!rows.length || (rounds !== 1 && !validRounds(rounds, rows.length))) return tasks;
  const ids = new Set(rows.map(row => row.id));
  return tasks.map(task => ids.has(task.id) ? { ...task, loop: rounds === 1 ? undefined : { id, rounds } } : task);
}

// The daemon compiles saved tasks in order and requires a distinct stable ID for each occurrence.
type QueueRow = SelectedTask & { loopSource?: string };
export function materializeLoops(tasks: SelectedTask[], clone = (task: SelectedTask) => task): QueueRow[] {
  const result: QueueRow[] = [];
  for (const rows of groupRows(tasks)) {
    result.push(...rows);
    const count = rows[0].loop?.rounds ?? 1;
    if (!validRounds(count, rows.length)) continue;
    for (let round = 2; round <= count; round++) {
      for (const task of rows) {
        result.push({ ...clone(task), id: task.id + '~loop' + round, loop: undefined,
          loopSource: task.id, expanded: false });
      }
    }
  }
  return result;
}

export function restoreLoopRows(tasks: SavedTask[]) {
  // Older web daemons retain IDs but discard loop and loopSource. Only fold
  // complete, contiguous rounds with the exact IDs produced by materializeLoops.
  const restored: SavedTask[] = [];
  const positions = new Map<string, number>();
  for (let i = 0; i < tasks.length;) {
    const row = tasks[i];
    const start = row.id.endsWith('~loop2') ? positions.get(row.id.slice(0, -6)) : undefined;
    if (start !== undefined) {
      const originals = restored.slice(start);
      const first = originals[0];
      let rounds = 1;
      while (rounds < maxRounds(originals.length) && originals.every((source, offset) => {
        const copy = tasks[i + offset];
        return copy?.id === source.id + '~loop' + (rounds + 1) &&
          copy.taskName === source.taskName && copy.customName === source.customName &&
          copy.enabled === source.enabled && (!copy.loopSource || copy.loopSource === source.id);
      })) {
        rounds++;
        i += originals.length;
      }
      if (rounds > 1) {
        const id = first.loop?.id || 'loop-' + first.id;
        originals.forEach((source, offset) => {
          restored[start + offset] = { ...source, loop: { id, rounds } };
        });
        positions.clear();
        continue;
      }
    }
    positions.set(row.id, restored.length);
    restored.push(row);
    i++;
  }
  return restored;
}

// Keyboard and context-menu moves use the destination row's parent.
export function moveLoopRows(tasks: SelectedTask[], from: number, to: number) {
  if (!tasks[from] || !tasks[to] || from === to) return tasks;
  return dropInQueue(tasks, {taskId: tasks[from].id}, {
    index: to + (from < to ? 1 : 0), loop: tasks[to].loop,
  });
}

export function loopStatus(task: SelectedTask, states?: Record<string, TaskRunStatus>): TaskRunStatus {
  const first = states?.[task.id] ?? 'idle';
  if (!states || !task.loop || task.loop.rounds > MAX_LOOP_COPIES + 1) return first;
  const all = new Set([first]);
  for (let i = 2; i <= task.loop.rounds; i++) all.add(states[task.id + '~loop' + i] ?? 'idle');
  for (const status of ['running', 'failed', 'pending', 'succeeded'] as const) {
    if (all.has(status)) return status;
  }
  return 'idle';
}
