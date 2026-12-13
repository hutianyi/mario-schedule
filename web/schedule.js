export const MINUTE = 60_000;
export const HIT_DURATION = 1250;
export const HIT_IMPACT = 390;
export const HURRY_SOUND_DELAY = 300;
export const FLAG_CLIMB_END = 1130;
export const FLAG_DURATION = 2250;
export const STAR_DURATION = 10_000;

const AHEAD = 5 * MINUTE;
const STAR_GAIN = 2 * MINUTE;
const LOW_FREE_MINUTES = 3;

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
  const { plan, deadlineAt } = state;
  const required = remainingTasks(plan).reduce((sum, task) => sum + remainingMs(task, now), 0);
  const budget = Math.max(0, plan.gameLimit * MINUTE - plan.gameUsedMs);
  const available = deadlineAt - now - required;
  const game = Math.max(0, Math.min(available, budget));
  return {
    game,
    gameGap: budget - game,
    free: Math.max(0, available - game),
    short: Math.max(0, -available),
    end: now + required + budget,
    balance: available - budget
  };
}

function timeLeft(ms) {
  if (ms === 0) return '0 分钟';
  if (ms < MINUTE) return '不到 1 分钟';
  return `${Math.floor(ms / MINUTE)} 分钟`;
}

export function gameGoalNotice(plan, result) {
  const tasksLeft = remainingTasks(plan).length > 0;
  if (plan.phase === 'done' || (plan.phase === 'active' && !tasksLeft)) return null;

  const doingTasks = plan.phase === 'active';
  const goal = result.game + result.gameGap;
  const goalLabel = `${plan.gameUsedMs > 0 ? '剩余目标' : '目标'} ${timeLeft(goal)}`;
  const free = result.free > 0 ? `还有 ${timeLeft(result.free)}自由时间` : '自由时间刚好用完';
  if (tasksLeft && result.short > 0) {
    const shortMinutes = Math.ceil(result.short / MINUTE);
    if (doingTasks) {
      const short = `任务还差约 ${shortMinutes} 分钟`;
      return { tone: 'conflict', title: goal > 0 ? `预计没有游戏时间，${short}` : short };
    }
    const short = `剩余任务预计超出截止时间 ${shortMinutes} 分钟`;
    return goal > 0 ? { tone: 'conflict', title: '预计没有游戏时间', detail: `${goalLabel} · ${short}` } :
      { tone: 'conflict', title: short };
  }
  if (goal === 0) {
    const detail = result.free > 0 ? free : doingTasks ? undefined : '任务刚好排到截止时间';
    return { tone: 'ready', title: '今晚没有安排游戏', detail };
  }
  if (result.game === 0) {
    const reason = tasksLeft ? '任务刚好排到截止时间' : '已到今晚截止时间';
    return { tone: 'conflict', title: tasksLeft ? '预计没有游戏时间' : '今晚游戏时间已到',
      detail: doingTasks ? undefined : `${goalLabel} · ${reason}` };
  }

  if (result.gameGap > 0) {
    if (result.gameGap < MINUTE && goal >= MINUTE && result.game >= MINUTE) {
      return { tone: 'reduced', title: `预计能玩接近 ${timeLeft(goal)}`,
        detail: doingTasks ? undefined : '离游戏目标还差不到 1 分钟' };
    }
    return { tone: 'reduced', title: `预计能玩 ${timeLeft(result.game)}`, detail: doingTasks ? undefined : goalLabel };
  }
  const tone = Math.floor(result.free / MINUTE) <= LOW_FREE_MINUTES ? 'reduced' : 'ready';
  return { tone, title: `预计能玩满 ${timeLeft(goal)}`, detail: doingTasks && result.free === 0 ? undefined : free };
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
  ['deadline', '结束时间', 'time'],
  ['game', '今天计划游戏时间', 'number'], ['exercise', '运动时间', 'number', '运动', 'routine'],
  ['chinese', '语文作业时间', 'number', '语文', 'study'],
  ['math', '数学作业时间', 'number', '数学', 'study'],
  ['english', '英语作业时间', 'number', '英语', 'study'],
  ['simple', '简单学时间', 'number', '简单学', 'study']
];

export function buildPlan(values, newTask, startClock) {
  const selected = planSteps.slice(2).filter(([key]) => values[key] > 0)
    .map(([key, , , label, kind]) => newTask(label, kind, values[key]));
  for (const { name, minutes } of values.extraTasks ?? []) {
    selected.push(newTask(name, 'routine', minutes));
  }
  const eye = anchor => newTask('眼睛放松', 'eye', 5, anchor);
  if (values.includeDinner !== false) {
    let clock = clockMinutes(startClock);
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
    selected.splice(dinnerIndex, 0, { ...newTask('吃饭', 'routine', values.dinner ?? 45), id: DINNER });
  }
  if (values.includeBath !== false) {
    selected.push({ ...newTask('洗漱', 'routine', values.bath ?? 15), id: BATH });
  }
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
  if (current && plan.format === 2 && current.id === BATH) target = deadlineAt - plan.gameLimit * MINUTE;
  const estimatedFinish = current && !resting ? now + remainingMs(current, now) : null;
  const delta = estimatedFinish != null ? target - estimatedFinish : latestDelta;
  let tone = 'idle';
  if (resting) tone = 'rest';
  else if (current && result.gameGap > 0) tone = 'behind';
  else if (current && delta >= AHEAD && finishedWork) tone = 'ahead';
  else if (current) tone = 'on-time';
  const age = star ? now - star.finishedAt : Infinity;
  // All screens use the completion time, including screens that learned about it on their next poll.
  const starAge = tone !== 'behind' && age >= 0 && age < STAR_DURATION ? age : null;
  return { tone, target, estimatedFinish, starAge, starId: starAge == null ? null : star.id };
}

export function completionFeedback(plan, task, pace) {
  if (!task || plan.flag) return null;
  if (task.id === pace.starId) return 'star';
  return task.elapsedMs - task.minutes * MINUTE >= 5 * MINUTE ? 'brick' : 'coin';
}

export function completionWasUndone(previous, next) {
  const undo = previous?.plan.undoCompletion;
  return undo && previous.day === next.day &&
    next.plan.tasks.some(task => task.id === undo.taskId && task.finishedAt === null);
}

export function newCourseEffect(previous, next, frame) {
  if (!previous || previous.day !== next.day) return undefined;
  const tasks = next.plan.tasks.filter(task => task.finishedAt != null);
  const latest = tasks[tasks.length - 1];
  // Give a connected TV time to receive a new completion on its four-second poll.
  const flag = next.plan.flag;
  if (flag && previous.plan.flag?.at !== flag.at && flag.at <= next.now && next.now - flag.at < 6000) {
    return { flag: true, id: latest?.finishedAt === flag.at ? latest.id : null, since: frame };
  }
  if (latest && !isBreak(latest) && latest.finishedAt <= next.now && next.now - latest.finishedAt < 6000 &&
      !previous.plan.tasks.some(task => task.id === latest.id && task.finishedAt != null)) {
    return { id: latest.id, since: frame };
  }
  return undefined;
}
