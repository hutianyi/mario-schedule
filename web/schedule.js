export const MINUTE = 60_000;
export const HIT_DURATION = 1250;
export const STAR_DURATION = 10_000;

const AHEAD = 5 * MINUTE;
const LATE = 2 * MINUTE;
const STAR_GAIN = 2 * MINUTE;

export function remainingTasks(plan) {
  return plan.tasks.filter(task => task.finishedAt === null);
}

export function actualMs(task, now) {
  return task.elapsedMs + (task.startedAt === null || task.finishedAt !== null
    ? 0 : Math.max(0, now - task.startedAt));
}

function remainingMs(task, now) {
  return Math.max(0, task.minutes * MINUTE - actualMs(task, now));
}

export function forecast(state, now) {
  const { plan, startAt, deadlineAt } = state;
  const base = plan.phase === 'draft' ? startAt : now;
  const required = remainingTasks(plan).reduce((sum, task) => sum + remainingMs(task, now), 0);
  const gameInProgress = plan.gameStartedAt === null
    ? 0 : Math.max(0, Math.min(now, plan.gameEndsAt) - plan.gameStartedAt);
  const bonus = plan.flag?.choice === 'game' ? (plan.flag.amount ?? 5) : 0;
  const budget = Math.max(0, (plan.gameLimit + bonus) * MINUTE - plan.gameUsedMs - gameInProgress);
  const available = deadlineAt - base - required;
  const game = Math.max(0, Math.min(available, budget));
  return {
    game,
    gameGap: budget - game,
    free: Math.max(0, available - game),
    short: Math.max(0, -available),
    end: base + required + budget,
    balance: available - budget
  };
}

export function withEyeBreaks(tasks, suppressed, newEye) {
  const existing = new Map(tasks.filter(task => task.autoFor).map(task => [task.autoFor, task]));
  const arranged = [];
  let study = 0;
  for (const task of tasks.filter(task => !task.autoFor)) {
    arranged.push(task);
    if (task.kind !== 'study') {
      study = 0;
      continue;
    }
    study += task.minutes;
    if (study >= 35) {
      if (!suppressed.includes(task.id)) {
        arranged.push(existing.get(task.id) ?? newEye(task.id));
      }
      study = 0;
    }
  }
  return arranged;
}

export const DINNER = 'fixed-dinner';
export const BATH = 'fixed-bath';

export const planSteps = [
  ['start', '开始时间', 'time'], ['deadline', '结束时间', 'time'],
  ['game', '今天计划游戏时间', 'number'], ['exercise', '运动时间', 'number', '运动', 'routine'],
  ['chinese', '语文作业时间', 'number', '语文', 'study'],
  ['math', '数学作业时间', 'number', '数学', 'study'],
  ['english', '英语作业时间', 'number', '英语', 'study'],
  ['simple', '简单学时间', 'number', '简单学', 'study']
];

export function buildPlan(values, newTask) {
  const selected = planSteps.slice(3).filter(([key]) => values[key] > 0)
    .map(([key, , , label, kind]) => newTask(label, kind, values[key]));
  const eye = anchor => newTask('眼睛放松', 'eye', 5, anchor);
  let clock = clockMinutes(values.start);
  const boundaries = [clock];
  const estimated = withEyeBreaks(selected, [], eye);
  for (let i = 0; i < estimated.length; i++) {
    clock += estimated[i].minutes;
    if (estimated[i + 1]?.autoFor !== estimated[i].id) boundaries.push(clock);
  }
  // Prefer the first boundary in the dinner window, otherwise the nearest boundary.
  const distance = value => Math.max(0, 17 * 60 + 30 - value, value - (18 * 60 + 30));
  const dinnerIndex = boundaries.reduce((best, value, index) =>
    distance(value) < distance(boundaries[best]) ? index : best, 0);
  selected.splice(dinnerIndex, 0, { ...newTask('吃饭', 'routine', 45), id: DINNER });
  selected.push({ ...newTask('洗漱', 'routine', 15), id: BATH });
  return withEyeBreaks(selected, [], eye);
}

export function clockMinutes(value) {
  const [hour, minute] = value.split(':').map(Number);
  return hour * 60 + minute;
}

export function isBreak(task) {
  return task.kind === 'eye' || task.kind === 'rest';
}

export function runnerPace(state, now, result = forecast(state, now)) {
  const { plan, startAt, deadlineAt } = state;
  if (plan.phase !== 'active' || plan.flag || plan.gameStartedAt != null) return { tone: 'idle' };

  let target = startAt;
  let latestDelta, star, current;
  let finishedWork = false;
  for (const task of plan.tasks) {
    target = task.plannedFinishAt ?? (target + (task.kind === 'rest' ? 0 : task.minutes * MINUTE));
    if (task.finishedAt == null) {
      current = task;
      break;
    }
    const delta = target - task.finishedAt;
    if (!isBreak(task)) {
      finishedWork = true;
      if (delta >= AHEAD && (latestDelta == null || latestDelta < AHEAD || delta - latestDelta >= STAR_GAIN)) star = task;
    }
    latestDelta = delta;
  }

  const resting = current && isBreak(current);
  if (current && !resting && result.short > LATE) return { tone: 'behind', delta: -result.short, deadline: true };

  if (current && plan.format === 2 && current.id === BATH) target = deadlineAt - plan.gameLimit * MINUTE;
  const delta = current && !resting ? target - now - remainingMs(current, now) : latestDelta;
  let tone = 'idle';
  if (resting) tone = 'rest';
  else if (current && delta < -LATE) tone = 'behind';
  else if (current && delta >= AHEAD && finishedWork) tone = 'ahead';
  else if (current) tone = 'on-time';
  const age = star ? now - star.finishedAt : Infinity;
  // All screens use the completion time, including screens that learned about it on their next poll.
  const starAge = tone !== 'behind' && age >= 0 && age < STAR_DURATION ? age : null;
  return { tone, delta, starAge, starId: starAge == null ? null : star.id };
}

export function paceLabel(pace) {
  if (pace.tone === 'ahead') return `领先 ${Math.floor(pace.delta / MINUTE)} 分钟`;
  if (pace.tone === 'behind') {
    const minutes = Math.ceil(-pace.delta / MINUTE);
    return pace.deadline ? `今晚预计超时 ${minutes} 分钟` : `比计划晚约 ${minutes} 分钟`;
  }
  if (pace.tone === 'rest') return '休息中';
  return '按计划进行';
}

export function newCompletion(previous, next, frame) {
  if (!previous || previous.day !== next.day) return undefined;
  const tasks = next.plan.tasks.filter(task => task.finishedAt != null);
  const latest = tasks[tasks.length - 1];
  // Give a connected TV time to receive a new completion on its four-second poll.
  if (latest && !isBreak(latest) && latest.finishedAt <= next.now && next.now - latest.finishedAt < 6000 &&
      !previous.plan.tasks.some(task => task.id === latest.id && task.finishedAt != null)) {
    return { id: latest.id, since: frame };
  }
  return undefined;
}
