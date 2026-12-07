import { drawCourse } from './course.js';
import { MINUTE, HIT_DURATION, forecast, newCompletion, paceLabel, runnerPace } from './schedule.js';

// Keep the board usable in older Android TV WebViews.
const byId = id => document.getElementById(id);
const connection = byId('connection');
const phase = byId('phase');
const current = byId('current');
const detail = byId('detail');
const next = byId('next');
const count = byId('count');
const day = byId('day');
const clock = byId('clock');
const course = byId('course');
const coursePanel = byId('course-panel');
const pace = byId('pace');
const goal = byId('goal');
const gameInfo = byId('game-info');
const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Shanghai' });

let snapshot;
let clockOffset = 0;
let request;
let retry;
let online = false;
let timedTask;
let gameEndsAt;
let effect;
let resumed = false;
let lastPaint = 0;

function write(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function timer(ms, countingDown) {
  const seconds = Math.max(0, countingDown ? Math.ceil(ms / 1000) : Math.floor(ms / 1000));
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
  } else if (gameEndsAt != null) {
    write(detail, now < gameEndsAt ? '剩余 ' + timer(gameEndsAt - now, true) : '游戏时间到');
  }
  if (coursePanel.hidden) return;
  const plan = snapshot.plan;
  const result = forecast(snapshot, now);
  const progress = runnerPace(snapshot, now, result);
  const minutes = value => Math.round(value / MINUTE);
  const timing = plan.phase === 'draft' || timedTask;
  pace.hidden = !timing;
  pace.dataset.tone = result.short > 0 || result.gameGap > 0 || progress.tone === 'behind' ? 'warning' : 'ready';
  if (timing) {
    const label = plan.phase === 'draft' ? '还未开始' : paceLabel(progress);
    const warning = result.short > 0 ? '今晚预计超时 ' + Math.ceil(result.short / MINUTE) + ' 分钟' :
      result.gameGap > 0 ? '预计游戏时间缩短' : '';
    write(pace, warning && warning !== label ? warning + ' · ' + label : label);
  }
  write(gameInfo, plan.phase === 'done' ? '已玩 ' + minutes(plan.gameUsedMs) + ' 分钟' :
    '游戏约 ' + minutes(result.game) + ' 分钟' + (minutes(result.free) ? ' · 自由 ' + minutes(result.free) + ' 分钟' : ''));
}

function animateCourse(frame) {
  const recent = effect && frame - effect.since < HIT_DURATION;
  if (online && !document.hidden && !coursePanel.hidden && frame - lastPaint >= (recent ? 25 : 125)) {
    const now = currentTime();
    drawCourse(course, snapshot.plan, now, recent ? effect : undefined, frame, runnerPace(snapshot, now));
    lastPaint = frame;
  }
  requestAnimationFrame(animateCourse);
}

function render() {
  const plan = snapshot.plan;
  const remaining = plan.tasks.filter(task => task.finishedAt == null);
  const total = plan.tasks.length;
  const completed = total - remaining.length;
  const first = remaining[0];
  const following = remaining[1];
  let label = '今晚安排';
  let title = '今晚还没排计划';
  let nextTask = '—';
  timedTask = undefined;
  gameEndsAt = undefined;

  if (plan.phase === 'done') {
    title = '今晚已结束';
  } else if (plan.gameEndsAt != null) {
    label = '现在';
    title = '游戏时间';
    gameEndsAt = plan.gameEndsAt;
  } else if (plan.phase === 'active' && first) {
    label = '当前任务';
    title = first.name;
    nextTask = following ? following.name + ' · ' + following.minutes + ' 分钟' : '最后一项进行中';
    timedTask = first;
  } else if (plan.phase === 'active') {
    title = '今晚的任务全部完成';
  } else if (plan.phase === 'draft') {
    title = '准备开始';
    if (first) nextTask = first.name + ' · ' + first.minutes + ' 分钟';
  }

  write(phase, label);
  write(current, title);
  write(next, nextTask);
  write(count, completed + ' / ' + total + ' 项');
  coursePanel.hidden = plan.phase === 'new';
  write(goal, plan.format === 2 ? '洗漱目标 ' + time.format(snapshot.deadlineAt - plan.gameLimit * MINUTE) : '截止 ' + plan.deadline);
  day.dateTime = snapshot.day;
  const parts = snapshot.day.split('-');
  const weekday = '日一二三四五六'[new Date(snapshot.day + 'T12:00:00Z').getUTCDay()];
  write(day, Number(parts[1]) + '月' + Number(parts[2]) + '日 星期' + weekday);
  detail.hidden = !timedTask && gameEndsAt == null;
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
    if (!online || !snapshot || snapshot.day !== result.day || resumed || document.hidden) effect = undefined;
    else effect = newCompletion(snapshot, result, performance.now()) || effect;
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
