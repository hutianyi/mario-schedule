import { drawCourse } from './course.js';
import { FLAG_DURATION, HIT_DURATION, completionWasUndone, forecast, gameGoalNotice, newCourseEffect, runnerPace } from './schedule.js';

// Keep the board usable in older Android TV WebViews.
const byId = id => document.getElementById(id);
const connection = byId('connection');
const phase = byId('phase');
const current = byId('current');
const detail = byId('detail');
const next = byId('next');
const nextPanel = byId('next-panel');
const tasksPanel = byId('tasks');
const celebration = byId('celebration');
const count = byId('count');
const day = byId('day');
const clock = byId('clock');
const course = byId('course');
const coursePanel = byId('course-panel');
const pace = byId('pace');
const goal = byId('goal');
const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Shanghai' });

let snapshot;
let clockOffset = 0;
let request;
let retry;
let flagCelebrationTimer;
let online = false;
let timedTask;
let effect;
let resumed = false;
let lastPaint = 0;

function write(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function timer(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function currentTime() {
  return Date.now() + clockOffset;
}

function updateClock() {
  if (!online) return;
  const now = currentTime();
  write(clock, time.format(now));
  if (timedTask) {
    const running = timedTask.startedAt == null ? 0 : Math.max(0, now - timedTask.startedAt);
    write(detail, '已用 ' + timer((timedTask.elapsedMs || 0) + running) + ' · 预计 ' + timedTask.minutes + ' 分钟');
  }
  if (coursePanel.hidden) return;
  const plan = snapshot.plan;
  const notice = gameGoalNotice(plan, forecast(snapshot, now));
  pace.hidden = !notice;
  if (notice) {
    pace.dataset.tone = notice.tone;
    write(pace, notice.detail ? notice.title + ' · ' + notice.detail : notice.title);
  }
}

function animateCourse(frame) {
  const duration = effect?.flag ? FLAG_DURATION : HIT_DURATION;
  const recent = effect && frame - effect.since < duration;
  if (online && !document.hidden && !coursePanel.hidden && frame - lastPaint >= (recent ? 25 : 125)) {
    const now = currentTime();
    drawCourse(course, snapshot.plan, now, recent ? effect : undefined, frame, runnerPace(snapshot, now));
    lastPaint = frame;
  }
  requestAnimationFrame(animateCourse);
}

function render() {
  clearTimeout(flagCelebrationTimer);
  const plan = snapshot.plan;
  const remaining = plan.tasks.filter(task => task.finishedAt == null);
  const total = plan.tasks.length;
  const completed = total - remaining.length;
  const first = remaining[0];
  const following = remaining[1];
  const celebrating = plan.phase === 'done' || (plan.phase === 'active' && !first && !plan.flag);
  const flagRemaining = celebrating && plan.flag && effect?.flag && !matchMedia('(prefers-reduced-motion: reduce)').matches
    ? effect.since + FLAG_DURATION - performance.now() : 0;
  const playingFlag = flagRemaining > 0;
  if (playingFlag) flagCelebrationTimer = setTimeout(render, flagRemaining);
  let label = '今晚安排';
  let title = '今晚还没排计划';
  let nextTask;
  timedTask = undefined;

  if (plan.phase === 'active' && first) {
    label = '当前任务';
    title = first.name;
    nextTask = following;
    timedTask = first;
  } else if (plan.phase === 'draft') {
    title = '准备开始';
    nextTask = first;
  }

  write(phase, label);
  write(current, title);
  celebration.hidden = !celebrating || playingFlag;
  tasksPanel.hidden = celebrating || (plan.phase === 'active' && !first);
  nextPanel.hidden = !nextTask;
  tasksPanel.classList.toggle('single-task', !nextTask);
  if (nextTask) write(next, nextTask.name + ' · ' + nextTask.minutes + ' 分钟');
  write(count, completed + ' / ' + total + ' 项');
  coursePanel.hidden = (celebrating && !playingFlag) || plan.phase === 'new';
  goal.hidden = plan.format === 2;
  if (!goal.hidden) write(goal, '截止 ' + plan.deadline);
  day.dateTime = snapshot.day;
  const parts = snapshot.day.split('-');
  const weekday = '日一二三四五六'[new Date(snapshot.day + 'T12:00:00Z').getUTCDay()];
  write(day, Number(parts[1]) + '月' + Number(parts[2]) + '日 星期' + weekday);
  detail.hidden = !timedTask;
  updateClock();
}

function disconnected() {
  online = false;
  connection.dataset.online = 'false';
  write(connection, '与 Mac 断开，正在重连');
  if (!snapshot) write(current, '暂时读不到今晚安排');
}

function refresh() {
  if (request) return;
  clearTimeout(retry);
  request = new XMLHttpRequest();
  request.open('GET', '/api/state');
  request.responseType = 'json';
  request.timeout = 4000;
  request.onload = () => {
    const result = request.response;
    if (request.status !== 200 || !result || !result.plan || !Array.isArray(result.plan.tasks)) {
      disconnected();
      return;
    }
    if (!online || !snapshot || snapshot.day !== result.day || resumed || document.hidden ||
        completionWasUndone(snapshot, result)) effect = undefined;
    else effect = newCourseEffect(snapshot, result, performance.now()) || effect;
    resumed = false;
    snapshot = result;
    clockOffset = result.now - Date.now();
    online = true;
    connection.dataset.online = 'true';
    write(connection, '已连接 Mac');
    render();
  };
  request.onerror = request.ontimeout = disconnected;
  request.onloadend = () => {
    request = undefined;
    retry = setTimeout(refresh, 4000);
  };
  request.send();
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
  else {
    resumed = true;
    effect = undefined;
  }
});
window.addEventListener('pageshow', event => {
  if (event.persisted) {
    resumed = true;
    effect = undefined;
  }
  refresh();
});
window.addEventListener('online', refresh);
window.addEventListener('offline', disconnected);
setInterval(updateClock, 1000);
requestAnimationFrame(animateCourse);
refresh();
