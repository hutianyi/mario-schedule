import { MINUTE, HIT_DURATION, DINNER, BATH, actualMs, buildPlan, forecast, isBreak, newCompletion, paceLabel, planSteps, remainingTasks, runnerPace, withEyeBreaks } from './schedule.js';
import { drawCourse } from './course.js';

const presets = [
  ['语文', 'study', 30], ['数学', 'study', 20], ['英语', 'study', 20],
  ['简单学', 'study', 15], ['运动', 'routine', 15],
  ['眼睛放松', 'eye', 5]
];
const kinds = { study: '作业', routine: '生活', eye: '眼睛放松', rest: '休息' };
const app = document.querySelector('#app');
const connection = document.querySelector('#connection');
const notice = document.querySelector('#notice');
const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Shanghai' });
const safe = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);
const minutes = ms => Math.round(ms / MINUTE);
const duration = ms => minutes(ms) ? `${minutes(ms)} 分钟` : (ms > 0 ? '不到 1 分钟' : '0 分钟');
const id = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('');
const newTask = (name, kind, minutes, autoFor = null) =>
  ({ id: id(), name, kind, minutes, autoFor, finishedAt: null, startedAt: null, elapsedMs: 0 });

let state;
let clockOffset = 0;
let editing = false;
let reordering = false;
let draft;
let dirty = false;
let busy = false;
let polling = false;
let saveTimer;
let request;
let lastCompleted;
let sorting;
let customOpen = false;
let wizard;
let settingsOpen = false;
let ticketOpen = false;
let effect;
let resumed = false;
let lastPaint = 0;
let draftConflictDay;

const fixedTask = task => state.plan.format === 2 && [DINNER, BATH].includes(task.id);
const lockedBath = task => state.plan.format === 2 && task.id === BATH;

function announce(message) {
  notice.textContent = message;
  notice.hidden = !message;
  const rewardError = app.querySelector('[data-reward-error]');
  if (rewardError) {
    rewardError.textContent = message;
    rewardError.hidden = !message;
  }
}

function status(connected) {
  connection.dataset.online = String(connected);
  connection.textContent = connected ? (dirty ? '有改动待保存' : '已连接 Mac') : 'Mac 连接中断';
}

async function send(body) {
  const response = await fetch('/api/state', {
    cache: 'no-store',
    signal: AbortSignal.timeout(5000),
    ...body && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mario-Schedule': '1' },
      body: JSON.stringify({ ...body, day: state.day, revision: state.revision })
    }
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(payload.error || '请求失败，请再试一次。');
    error.latest = payload.state;
    throw error;
  }
  return payload;
}

function accept(next) {
  if (state?.day !== next.day || resumed || document.hidden || connection.dataset.online !== 'true') effect = undefined;
  else effect = newCompletion(state, next, performance.now()) ?? effect;
  resumed = false;
  clockOffset = next.now - Date.now();
  state = next;
  status(true);
}

async function refresh() {
  if (polling || busy || request || dirty || sorting || wizard || settingsOpen) return;
  polling = true;
  try {
    const next = await send();
    if (busy || request || dirty || sorting || wizard || settingsOpen) return;
    if (state && next.revision < state.revision) return;
    if (!state || next.day !== state.day || next.revision !== state.revision) {
      if (state && next.plan.phase !== state.plan.phase) editing = false;
      accept(next);
      draft = undefined;
      lastCompleted = undefined;
      render();
    } else {
      accept(next);
    }
  } catch {
    status(false);
  } finally {
    polling = false;
  }
}

function currentTime() {
  return Date.now() + clockOffset;
}

function draftFromPlan() {
  return { ...state.plan, tasks: remainingTasks(state.plan).map(task => ({ ...task })), suppressed: [...state.plan.suppressed] };
}

function editView() {
  return state.plan.phase === 'draft' || editing;
}

function editSnapshot() {
  if (!draft) return state;
  const at = value => Date.parse(`${state.day}T${value}:00+08:00`);
  return { ...state, plan: draft, startAt: at(draft.start), deadlineAt: at(draft.deadline) };
}

function validDraft() {
  return /^\d\d:\d\d$/.test(draft.start) && /^\d\d:\d\d$/.test(draft.deadline) &&
    draft.start < draft.deadline && Number.isInteger(draft.gameLimit) &&
    draft.gameLimit >= 0 && draft.gameLimit <= 720 &&
    draft.tasks.every(task => Number.isInteger(task.minutes) && task.minutes >= 1 && task.minutes <= 720);
}

function scheduleSave() {
  dirty = true;
  status(true);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void flush(), 400);
}

async function flush() {
  clearTimeout(saveTimer);
  while (request) {
    if (!await request) return false;
  }
  if (!dirty) return true;
  if (!draft || !validDraft()) {
    announce('请检查时间。截止要晚于开始，游戏时间为 0–720 分钟，卡片为 1–720 分钟。');
    return false;
  }
  dirty = false;
  const payload = { action: 'save', ...draft };
  const operation = async () => {
    try {
      accept(await send(payload));
      const retry = document.querySelector('[data-action="retry"]');
      if (retry) retry.hidden = true;
      announce('');
      return true;
    } catch (error) {
      if (error.latest) {
        accept(error.latest);
        draft = undefined;
        dirty = false;
        if (state.plan.phase !== 'active' || state.plan.gameStartedAt !== null) editing = false;
        render();
        announce('另一台设备已更新今晚的安排。请在最新记录上重新修改。');
      } else {
        dirty = true;
        status(false);
        announce('改动还在这一页。请确认 Mac 已连接，再点「重试保存」。');
        document.querySelector('[data-action="retry"]')?.removeAttribute('hidden');
      }
      return false;
    } finally {
      request = undefined;
    }
  };
  request = operation();
  return request;
}

async function perform(action, fields = {}) {
  if (busy) return;
  busy = true;
  try {
    if (dirty || request) {
      if (!await flush()) return;
    }
    accept(await send({ action, ...fields }));
    if (action === 'complete') lastCompleted = fields.id;
    if (action === 'setup') wizard = undefined;
    if (action === 'reward') ticketOpen = true;
    if (action === 'save' || action === 'defaults') settingsOpen = false;
    if (action === 'start' || action === 'finish') editing = false;
    draft = undefined;
    announce('');
    render();
    return true;
  } catch (error) {
    if (error.latest) {
      accept(error.latest);
      draft = undefined;
      editing = false;
      if (!['draft', 'new'].includes(state.plan.phase)) wizard = undefined;
      settingsOpen = false;
      render();
      announce(error.message);
    } else {
      announce(error.message === 'Failed to fetch' ? '暂时连不上 Mac，请稍后重试。' : error.message);
      void refresh();
    }
  } finally {
    busy = false;
  }
}

function dateLabel() {
  const [, month, day] = state.day.split('-').map(Number);
  const weekday = ['日', '一', '二', '三', '四', '五', '六'][new Date(`${state.day}T12:00:00Z`).getUTCDay()];
  return `${month}月${day}日 星期${weekday}`;
}

function header(actions = '') {
  return `<header class="page-title"><h1>${dateLabel()} <time data-now></time></h1>
    <div class="page-actions">${actions}</div></header>`;
}

function settingsInput(key, label, type, value) {
  const limits = type === 'number' ? 'min="0" max="720" step="1" inputmode="numeric"' : '';
  return `<label>${label}<span class="input-unit"><input name="${key}" type="${type}" value="${safe(value)}" ${limits} required>${type === 'number' ? '<span>分钟</span>' : ''}</span></label>`;
}

function wizardPage() {
  if (!wizard) {
    return `${header()}<section class="panel entry"><button class="primary big" data-action="wizard">开始计划 <span aria-hidden="true">▶</span></button></section>`;
  }
  const [key, label, type] = planSteps[wizard.index];
  const last = wizard.index === planSteps.length - 1;
  return `${header()}<form class="panel wizard" id="wizard-form">
    <div class="wizard-progress"><span>${wizard.index + 1} / ${planSteps.length}</span>
      <progress value="${wizard.index + 1}" max="${planSteps.length}" aria-label="计划确认进度"></progress></div>
    ${settingsInput(key, label, type, wizard.values[key])}
    <p class="field-error" id="wizard-error" role="alert"></p>
    <div class="form-actions"><button class="secondary" type="button" data-action="wizard-back">${wizard.index ? '上一步' : '返回'}</button>
      <button class="primary" type="submit">${last ? '生成计划' : '下一步 ▶'}</button></div>
  </form>`;
}

function settingsPage() {
  const plan = state.plan;
  return `${header('<button class="secondary" data-action="close-settings">返回今晚</button>')}
  <section class="panel settings-block"><h2>今晚的时间</h2>
    <form id="today-settings">
      <div class="settings-grid">${settingsInput('start', '开始时间', 'time', plan.start)}
      ${settingsInput('deadline', '结束时间', 'time', plan.deadline)}
      ${settingsInput('game', '今天计划游戏时间', 'number', plan.gameLimit)}</div>
      <button class="primary" type="submit">保存今晚的时间</button>
    </form>
  </section>
  <section class="panel settings-block"><h2>每天的默认时间</h2>
    <form id="default-settings">
      <div class="settings-grid">${planSteps.map(([key, label, type]) =>
        settingsInput(key, key === 'game' ? '游戏时间' : label, type, state.defaults[key])).join('')}</div>
      <button class="primary" type="submit">保存默认时间</button>
    </form>
  </section>`;
}

function coursePanel() {
  return `<section class="course panel" aria-label="今晚任务进度">
    <div class="schedule-alert" data-schedule-alert hidden>
      <div role="status" aria-live="polite">
        <strong data-alert-title></strong>
        <p data-alert-detail></p>
      </div>
      <button class="secondary" data-action="settings" data-adjust-plan>调整计划</button>
    </div>
    <p class="pace" data-pace>还未开始</p>
    <canvas id="course" role="img" aria-label="像素小跑者的任务路线"></canvas>
    <div class="course-info"><span data-count></span><span data-goal></span><span data-game-info></span></div>
  </section>`;
}

function sortableRow(enabled) {
  return enabled ? 'data-sortable tabindex="0" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"' : '';
}

function taskCard(task, { editable = false, movable = false, current = false, complete = false, latest = false } = {}) {
  const locked = fixedTask(task);
  const caption = complete ? `用时 ${duration(task.elapsedMs)}` :
    task.id === BATH && locked ? '完成后解锁游戏' :
    current ? '现在做这项' : task.autoFor ? '自动安排' : kinds[task.kind];
  return `<li class="task-card task-row ${task.kind}${complete ? ' is-complete' : ''}${latest ? ' just-completed' : ''}${current ? ' is-current' : ''}" data-row="${task.id}" ${sortableRow(movable)}>
    <div class="task-name"><strong>${complete ? '<span aria-hidden="true">✓ </span>' : ''}${safe(task.name)}</strong><small>${caption}</small></div>
    ${editable && !locked
      ? `<label class="estimate"><input aria-label="${safe(task.name)}预计分钟数" type="number" inputmode="numeric" min="1" max="720" step="1" value="${task.minutes ?? ''}" data-minutes="${task.id}"><span>分钟</span></label>`
      : `<span class="planned">${task.minutes} 分钟</span>`}
    ${editable && movable && !locked ? `<button type="button" class="remove" data-action="remove" data-id="${task.id}" aria-label="删除${safe(task.name)}">×</button>` : ''}
  </li>`;
}

function editTasks() {
  const first = state.plan.phase === 'active' ? 1 : 0;
  return draft.tasks.length ? draft.tasks.map((task, index) => taskCard(task,
    { editable: true, movable: index >= first && !lockedBath(task), current: index < first }
  )).join('') : '<li class="empty">从下方选一张卡片。</li>';
}

function editor() {
  draft ??= draftFromPlan();
  const planning = state.plan.phase === 'draft';
  const start = planning
    ? '<button class="primary" data-action="start">开始做任务 ▶</button>'
    : '<button class="primary" data-action="back">返回今晚</button>';
  return `${header(`
    ${planning ? '<button class="secondary" data-action="wizard">重新计划</button>' : ''}
    <button class="secondary" data-action="settings">设置</button>${start}`)}
  ${coursePanel()}
  <section class="panel tasks-panel">
    <div class="section-head"><h2>今晚的顺序</h2><span>按住卡片，上下拖动</span></div>
    <ol class="task-list" id="edit-tasks">${editTasks()}</ol>
    ${gameRow()}
    <div class="picker">
      ${presets.map(([name], index) => `<button class="chip" data-action="add" data-index="${index}">＋ ${name}</button>`).join('')}
      ${state.plan.format === 2 ? '' : '<button class="chip" data-action="add-legacy-routine" data-name="吃饭">＋ 吃饭</button><button class="chip" data-action="add-legacy-routine" data-name="洗漱">＋ 洗漱</button>'}
      <button class="chip" data-action="custom" aria-expanded="${customOpen}">＋ 自定义</button>
    </div>
    <form id="custom-task" class="custom-form" ${customOpen ? '' : 'hidden'}>
      <label>任务名称<input name="name" maxlength="32" required></label>
      <label>类型<select name="kind"><option value="study">作业</option><option value="routine">生活</option></select></label>
      <label>分钟<input name="minutes" type="number" inputmode="numeric" min="1" max="720" value="15" required></label>
      <button class="primary" type="submit">加入</button>
    </form>
    <button class="secondary retry" data-action="retry" hidden>重试保存</button>
  </section>`;
}

function completedMessage(task) {
  if (isBreak(task)) return task.kind === 'eye' ? '眼睛放松已结束' : '休息已结束';
  const difference = task.minutes - minutes(task.elapsedMs);
  if (difference > 0) return `${safe(task.name)}省了 ${difference} 分钟`;
  if (difference < 0) return `${safe(task.name)}多用了 ${-difference} 分钟`;
  return `${safe(task.name)}按时完成`;
}

function gameRow() {
  return `<div class="game-row"><strong>游戏</strong><span>${state.plan.format === 2 ? '洗漱后解锁' : '任务完成后解锁'}</span></div>`;
}

function rewardDialog(flag) {
  if (!flag || flag.tier !== 'top') return '';
  if (!flag.choice) {
    const amounts = state.rewardAmounts;
    return `<dialog class="reward-dialog panel" id="reward-dialog" aria-labelledby="reward-title">
      <div class="pixel-star" aria-hidden="true"></div>
      <h2 id="reward-title">旗杆登顶！</h2><p>挑一份你喜欢的奖励</p>
      <div class="reward-options">
        <button class="reward-option game-option" data-action="reward" data-choice="game"><strong>+${amounts.game} 分钟</strong><span>游戏时间</span></button>
        <button class="reward-option money-option" data-action="reward" data-choice="money"><strong>+${amounts.money} 元</strong><span>零花钱</span></button>
      </div>
      <p class="field-error" data-reward-error role="alert" hidden></p>
    </dialog>`;
  }
  if (!ticketOpen) return '';
  const title = flag.choice === 'game' ? `游戏时间 +${flag.amount ?? 5} 分钟` :
    `零花钱 +${flag.amount ?? 3} 元`;
  return `<dialog class="reward-dialog panel" id="reward-dialog" aria-labelledby="reward-title">
    <div class="pixel-star" aria-hidden="true"></div>
    <h2 id="reward-title">奖励到手！</h2>
    <div class="reward-ticket"><p>${dateLabel()}</p><strong>${title}</strong></div>
    <p>把这一页给爸爸妈妈看，就可以找他们兑换奖励。</p>
    <button class="primary" data-action="close-ticket">回到今晚</button>
  </dialog>`;
}

function live() {
  const plan = state.plan;
  const tasks = remainingTasks(plan);
  const completed = plan.tasks.filter(task => task.finishedAt !== null);
  const previous = completed.find(task => task.id === lastCompleted) ?? completed.at(-1);
  const [current, next] = tasks;
  const playing = plan.gameStartedAt !== null;
  const done = plan.phase === 'done';
  const locked = plan.flag || done || playing;
  const awaitingReward = plan.flag?.tier === 'top' && !plan.flag.choice;
  const flagTitle = { top: '登上旗杆顶端！', middle: '到达旗杆！', low: '完成今晚的任务！' }[plan.flag?.tier];
  let hero;
  if (done) {
    hero = '<h2>今晚结束啦</h2>';
  } else if (current) {
    hero = `<p class="eyebrow">现在做这项</p><h2>${safe(current.name)}</h2>
      <p class="elapsed" data-elapsed></p><button class="primary big" data-action="complete" data-id="${current.id}">做完了 ✓</button>
      ${next ? `<p class="next">下一项 ${safe(next.name)} · ${next.minutes} 分钟</p>` : ''}`;
  } else if (playing) {
    hero = '<p class="eyebrow">正在玩游戏</p><h2 data-countdown></h2><button class="primary" data-action="gameStop">结束游戏</button>';
  } else {
    const used = plan.gameUsedMs ? `<p class="elapsed">今晚已玩 ${duration(plan.gameUsedMs)}</p>` : '';
    hero = `<h2>${flagTitle ?? '今晚的任务完成啦！'}</h2>${used}
      ${awaitingReward ? '' : '<div class="form-actions"><button class="primary" data-action="gameStart">开始游戏</button><button class="secondary" data-action="finish">结束今晚</button></div>'}`;
  }
  const allowRest = !done && !playing && !plan.flag && (!current || (!lockedBath(current) && !['eye', 'rest'].includes(current.kind)));
  const movable = tasks.slice(1).filter(task => !lockedBath(task)).length > 1;
  return `${header(`
    ${plan.flag?.choice ? '<button class="secondary" data-action="ticket">看奖励</button>' : ''}
    ${locked ? '' : '<button class="secondary" data-action="edit">编辑任务</button><button class="secondary" data-action="settings">设置</button>'}`)}
  ${coursePanel()}
  <section class="hero panel" aria-label="当前安排">${hero}</section>
  ${previous ? `<p class="feedback">✓ ${completedMessage(previous)}</p>` : ''}
  ${allowRest ? '<button class="secondary rest-button" data-action="rest">先休息 · 5 分钟</button>' : ''}
  ${tasks.length > 1 ? `<section class="panel tasks-panel">
    <div class="section-head"><h2>接下来</h2>${movable ? `<button class="text-button" data-action="queue">${reordering ? '完成调整' : '调整顺序'}</button>` : ''}</div>
    <ol class="task-list">${tasks.slice(1).map(task => taskCard(task, { movable: reordering && !lockedBath(task) })).join('')}</ol>
    ${gameRow()}
  </section>` : ''}
  ${completed.length ? `<section class="panel tasks-panel completed"><h2>已完成 · ${completed.length} 项</h2>
    <ol class="task-list">${completed.map(task => taskCard(task, { complete: true, latest: recentEffect()?.id === task.id })).join('')}</ol>
  </section>` : ''}
  ${rewardDialog(plan.flag)}`;
}

function recentEffect() {
  return effect && performance.now() - effect.since < HIT_DURATION ? effect : undefined;
}

function openRewardDialog() {
  const dialog = document.querySelector('#reward-dialog');
  if (!dialog) return;
  const delay = state.plan.flag?.choice || matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 0 : Math.max(0, HIT_DURATION - (performance.now() - (recentEffect()?.since ?? -2000)));
  setTimeout(() => {
    if (dialog.isConnected && !dialog.open) dialog.showModal();
  }, delay);
}

function render() {
  endSort(false);
  app.setAttribute('aria-busy', 'false');
  app.innerHTML = wizard || state.plan.phase === 'new' ? wizardPage() :
    settingsOpen ? settingsPage() : editView() ? editor() : live();
  updateClock();
  paintCourse(performance.now());
  openRewardDialog();
}

function updateScheduleAlert(plan, result, pace) {
  const banner = app.querySelector('[data-schedule-alert]');
  if (!banner) return;
  const planning = plan.phase === 'draft';
  const working = plan.phase === 'active' && !plan.flag && remainingTasks(plan).length > 0;
  const conflict = result.short > 0 || result.gameGap > 0;
  if (planning && conflict) draftConflictDay = state.day;
  let tone = '';
  let title = '';
  let detail = '';
  if (planning && conflict) {
    tone = 'conflict';
    title = '今晚的时间有冲突';
    if (result.short > 0) {
      detail = `游戏时间减到 0，任务还是排不下，至少需要再腾出 ${duration(result.short)}。`;
    } else {
      detail = `计划玩 ${plan.gameLimit} 分钟，预计只能玩 ${duration(result.game)}，还差 ${duration(result.gameGap)}。`;
    }
  } else if (planning && draftConflictDay === state.day) {
    tone = 'resolved';
    title = '时间安排好了';
    detail = plan.gameLimit > 0 ? `按现在的安排，可以玩满 ${plan.gameLimit} 分钟。` : '今晚的任务都能排进结束时间。';
  } else if (working && result.short > 0) {
    tone = 'conflict';
    title = '剩余任务预计会超时';
    detail = `游戏时间已减到 0，按现在的进度还差 ${duration(result.short)}。`;
  } else if (working && result.gameGap > 0) {
    tone = 'reduced';
    title = '预计游戏时间缩短';
    detail = `按现在的进度，预计还能玩 ${duration(result.game)}。`;
  }
  if (working && tone && (pace.tone === 'ahead' || (pace.tone === 'behind' && !pace.deadline) || pace.tone === 'rest')) {
    detail += ` ${paceLabel(pace)}。`;
  }
  banner.hidden = !tone;
  banner.dataset.tone = tone;
  app.querySelector('[data-pace]').hidden = Boolean(tone);
  banner.querySelector('[data-adjust-plan]').hidden = !planning || tone !== 'conflict';
  for (const [selector, text] of [['[data-alert-title]', title], ['[data-alert-detail]', detail]]) {
    const element = banner.querySelector(selector);
    if (element.textContent !== text) element.textContent = text;
  }
}

function updateClock() {
  if (!state) return;
  const view = editView() ? editSnapshot() : state;
  const now = currentTime();
  const result = forecast(view, now);
  const progress = runnerPace(state, now, view === state ? result : undefined);
  const set = (selector, value) => {
    const element = app.querySelector(selector);
    if (element) element.textContent = value;
  };
  set('[data-now]', time.format(now));
  const plan = state.plan;
  updateScheduleAlert(view.plan, result, progress);
  const pace = app.querySelector('[data-pace]');
  if (pace) {
    let tone = progress.tone;
    let message = paceLabel(progress);
    if (plan.flag) {
      const delta = plan.flag.targetAt - plan.flag.at;
      tone = delta > 2 * MINUTE ? 'ahead' : delta < -2 * MINUTE ? 'behind' : 'on-time';
      const label = tone === 'ahead' ? `提前 ${duration(delta)}` : tone === 'behind' ? `落后 ${duration(-delta)}` : '准时';
      message = `洗漱完成时 · ${label}`;
    } else if (tone === 'idle') {
      tone = 'waiting';
      message = plan.phase === 'draft' ? '还未开始' : '任务已完成';
    }
    pace.dataset.tone = tone;
    if (pace.textContent !== message) pace.textContent = message;
  }
  const doneCount = view.plan.tasks.filter(task => task.finishedAt !== null).length +
    (draft && editView() ? plan.tasks.filter(task => task.finishedAt !== null).length : 0);
  const total = view.plan.tasks.length + (draft && editView() ? plan.tasks.filter(task => task.finishedAt !== null).length : 0);
  set('[data-count]', `${doneCount} / ${total} 项`);
  const target = view.deadlineAt - view.plan.gameLimit * MINUTE;
  set('[data-goal]', view.plan.format === 2 ? `洗漱目标 ${time.format(target)}` : `截止 ${view.plan.deadline}`);
  set('[data-game-info]', plan.phase === 'done' ? `已玩 ${duration(plan.gameUsedMs)}` :
    `游戏约 ${minutes(result.game)} 分钟${minutes(result.free) ? ` · 自由 ${minutes(result.free)} 分钟` : ''}`);
  const [current] = remainingTasks(plan);
  if (current) set('[data-elapsed]', `已用 ${duration(actualMs(current, now))} · 预计 ${current.minutes} 分钟`);
  const startGame = app.querySelector('[data-action="gameStart"]');
  if (startGame) startGame.disabled = result.game <= 0;
  if (plan.gameEndsAt !== null) {
    const seconds = Math.max(0, Math.ceil((plan.gameEndsAt - now) / 1000));
    set('[data-countdown]', seconds ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '游戏时间到');
    if (!seconds) void refresh();
  }
}

function paintCourse(frame) {
  const canvas = app.querySelector('#course');
  if (!canvas) return;
  const view = editView() ? editSnapshot() : state;
  const plan = draft && editView()
    ? { ...view.plan, tasks: [...state.plan.tasks.filter(task => task.finishedAt !== null), ...draft.tasks] }
    : view.plan;
  const now = currentTime();
  drawCourse(canvas, plan, now, recentEffect(), frame, runnerPace(state, now));
}

function animateCourse(frame) {
  if (!document.hidden && frame - lastPaint >= (recentEffect() ? 25 : 125)) {
    paintCourse(frame);
    lastPaint = frame;
  }
  requestAnimationFrame(animateCourse);
}

function applyEyeBreaks() {
  if (state.plan.phase === 'draft' && validDraft()) {
    draft.tasks = withEyeBreaks(draft.tasks, draft.suppressed, anchor => newTask('眼睛放松', 'eye', 5, anchor));
  }
}

function renderTaskList() {
  const list = document.querySelector('#edit-tasks');
  if (!list) return;
  const activeRow = document.activeElement?.matches('[data-minutes]')
    ? document.activeElement.closest('[data-row]') : null;
  if (!activeRow) {
    list.innerHTML = editTasks();
  } else {
    const updated = document.createElement('ol');
    updated.innerHTML = editTasks();
    for (const child of [...list.children]) {
      if (child !== activeRow) child.remove();
    }
    let afterActive = false;
    for (const row of [...updated.children]) {
      if (row.dataset.row === activeRow.dataset.row) {
        activeRow.querySelector('.task-name').replaceWith(row.querySelector('.task-name'));
        afterActive = true;
      } else {
        list.insertBefore(row, afterActive ? null : activeRow);
      }
    }
  }
  updateClock();
}

function addTask(task) {
  if (draft.tasks.length >= 90) {
    announce('今晚的卡片已经够多了。');
    return;
  }
  const beforeBath = draft.tasks.findIndex(lockedBath);
  draft.tasks.splice(beforeBath < 0 ? draft.tasks.length : beforeBath, 0, task);
  applyEyeBreaks();
  renderTaskList();
  scheduleSave();
}

function detach(task) {
  if (task.autoFor) {
    if (!draft.suppressed.includes(task.autoFor)) draft.suppressed.push(task.autoFor);
    task.autoFor = null;
  }
}

function moveTask(taskId, targetIndex) {
  const tasks = editView() ? draft.tasks : remainingTasks(state.plan);
  const first = state.plan.phase === 'draft' ? 0 : 1;
  const source = tasks.findIndex(task => task.id === taskId);
  if (source < first || targetIndex < first || targetIndex >= tasks.length || source === targetIndex ||
    lockedBath(tasks[source]) || lockedBath(tasks[targetIndex])) return;
  const crossed = tasks.slice(Math.min(source, targetIndex), Math.max(source, targetIndex) + 1);
  const [task] = tasks.splice(source, 1);
  tasks.splice(targetIndex, 0, task);
  if (editView()) {
    crossed.forEach(detach);
    applyEyeBreaks();
    renderTaskList();
    scheduleSave();
  } else {
    void perform('reorder', { ids: tasks.map(item => item.id), detached: taskId });
  }
}

app.addEventListener('input', event => {
  const input = event.target;
  if (!draft) return;
  if (input.dataset.setting) {
    draft[input.dataset.setting] = input.type === 'number' ? (input.valueAsNumber || (input.value === '0' ? 0 : null)) : input.value;
  } else if (input.dataset.minutes) {
    const task = draft.tasks.find(item => item.id === input.dataset.minutes);
    task.minutes = Number.isNaN(input.valueAsNumber) ? null : input.valueAsNumber;
    detach(task);
  } else {
    return;
  }
  if (validDraft()) {
    const previous = draft.tasks.map(task => task.id).join();
    applyEyeBreaks();
    const list = document.querySelector('#edit-tasks');
    if (list && (input.dataset.minutes || previous !== draft.tasks.map(task => task.id).join())) {
      renderTaskList();
    }
  }
  updateClock();
  scheduleSave();
});

app.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]');
  if (!button || busy) return;
  const { action, id: taskId, index } = button.dataset;
  if (action === 'wizard') {
    if (dirty && !await flush()) return;
    wizard = { index: 0, values: { ...state.defaults } };
    render();
  } else if (action === 'wizard-back') {
    if (wizard.index) wizard.index--;
    else wizard = undefined;
    render();
  } else if (action === 'settings' || action === 'close-settings') {
    if (action === 'settings' && !await flush()) return;
    settingsOpen = action === 'settings';
    render();
  } else if (action === 'ticket' || action === 'close-ticket') {
    ticketOpen = action === 'ticket';
    render();
  } else if (action === 'reward') {
    void perform(action, { choice: button.dataset.choice });
  } else if (action === 'edit' || action === 'back') {
    if (action === 'back' && !await flush()) return;
    editing = action === 'edit';
    draft = undefined;
    render();
  } else if (action === 'queue') {
    reordering = !reordering;
    render();
  } else if (action === 'remove') {
    detach(draft.tasks.find(task => task.id === taskId));
    draft.tasks = draft.tasks.filter(task => task.id !== taskId);
    draft.suppressed = draft.suppressed.filter(anchor => anchor !== taskId);
    applyEyeBreaks();
    renderTaskList();
    scheduleSave();
  } else if (action === 'add') {
    addTask(newTask(...presets[Number(index)]));
  } else if (action === 'add-legacy-routine') {
    const name = button.dataset.name;
    addTask(newTask(name, 'routine', name === '吃饭' ? 45 : 15));
  } else if (action === 'custom') {
    customOpen = !customOpen;
    button.setAttribute('aria-expanded', String(customOpen));
    const form = document.querySelector('#custom-task');
    form.hidden = !customOpen;
    if (customOpen) form.elements.name.focus();
  } else if (action === 'retry') {
    if (await flush()) render();
  } else {
    void perform(action, taskId ? { id: taskId } : {});
  }
});

app.addEventListener('input', event => {
  if (wizard && event.target.form?.id === 'wizard-form') {
    wizard.values[event.target.name] = event.target.value;
  }
});

app.addEventListener('submit', async event => {
  const form = event.target;
  event.preventDefault();
  if (busy) return;
  if (form.id === 'wizard-form') {
    const [key, , type] = planSteps[wizard.index];
    const value = form.elements[key].value;
    wizard.values[key] = type === 'number' ? Number(value) : value;
    if (key === 'deadline' && value <= wizard.values.start) {
      form.querySelector('#wizard-error').textContent = '结束时间要晚于开始时间。';
      return;
    }
    if (wizard.index < planSteps.length - 1) {
      wizard.index++;
      render();
      document.querySelector('#wizard-form input').focus();
    } else {
      const { start, deadline, game } = wizard.values;
      await perform('setup', { start, deadline, gameLimit: game, tasks: buildPlan(wizard.values, newTask) });
    }
    return;
  }
  const fields = new FormData(form);
  if (form.id === 'default-settings' || form.id === 'today-settings') {
    if (fields.get('deadline') <= fields.get('start')) {
      announce('结束时间要晚于开始时间。');
      return;
    }
    const settings = Object.fromEntries([...fields].map(([key, value]) =>
      [key, ['start', 'deadline'].includes(key) ? value : Number(value)]));
    const saved = form.id === 'default-settings'
      ? await perform('defaults', settings)
      : await perform('save', { ...draftFromPlan(), ...settings, gameLimit: settings.game });
    if (saved) announce(form.id === 'default-settings' ? '已保存每天的默认时间。' : '已保存今晚的时间。');
    return;
  }
  if (form.id !== 'custom-task') return;
  const name = fields.get('name').trim();
  if (!name || (state.plan.format === 2 && ['吃饭', '洗漱'].includes(name))) {
    announce(name ? '吃饭和洗漱已经排在今晚的计划里。' : '请填写任务名称。');
    return;
  }
  addTask(newTask(name, fields.get('kind'), Number(fields.get('minutes'))));
  form.reset();
  customOpen = false;
  form.hidden = true;
  app.querySelector('[data-action="custom"]').setAttribute('aria-expanded', 'false');
});

app.addEventListener('cancel', event => {
  if (event.target.id !== 'reward-dialog') return;
  event.preventDefault();
  if (ticketOpen) {
    ticketOpen = false;
    render();
  }
}, true);

function sortCandidate(event) {
  if (busy || sorting || event.target.closest('button, input, select, label')) return;
  const row = event.target.closest('[data-sortable]');
  if (row?.parentElement.querySelectorAll('[data-sortable]').length > 1) return row;
}

function beginSort(row, key, x, y) {
  sorting = { row, key, x, y, currentY: y };
}

function liftCard() {
  const { row, y } = sorting;
  const bounds = row.getBoundingClientRect();
  const rows = [...row.parentElement.querySelectorAll('[data-sortable]')];
  const gap = document.createElement('li');
  gap.className = 'drop-space';
  gap.style.height = `${bounds.height}px`;
  gap.setAttribute('aria-hidden', 'true');
  const floating = row.cloneNode(true);
  floating.classList.add('floating-card');
  floating.inert = true;
  floating.setAttribute('aria-hidden', 'true');
  Object.assign(floating.style, { top: '0', left: `${bounds.left}px`, width: `${bounds.width}px` });
  row.before(gap);
  row.hidden = true;
  document.body.append(floating);
  Object.assign(sorting, { gap, floating, rows, offset: y - bounds.top });
  document.body.classList.add('sorting-cards');
}

function positionCard() {
  const { row, rows, currentY, offset, gap, floating } = sorting;
  floating.style.transform = `translateY(${currentY - offset}px)`;
  const before = rows.find(candidate => {
    if (candidate === row) return false;
    const bounds = candidate.getBoundingClientRect();
    return currentY < bounds.top + bounds.height / 2;
  });
  if (before) {
    if (gap.nextElementSibling !== before) before.before(gap);
  } else if (gap !== row.parentElement.lastElementChild) {
    row.parentElement.append(gap);
  }
}

function scrollWhileSorting() {
  if (!sorting?.floating) return;
  const y = sorting.currentY;
  const edge = 56;
  const delta = y < edge ? -Math.min(14, (edge - y) / 3)
    : y > innerHeight - edge ? Math.min(14, (y - innerHeight + edge) / 3) : 0;
  if (delta) {
    const before = scrollY;
    window.scrollBy(0, delta);
    if (scrollY !== before) positionCard();
  }
  sorting.frame = requestAnimationFrame(scrollWhileSorting);
}

function moveCard(y) {
  sorting.currentY = y;
  if (!sorting.floating) {
    liftCard();
    sorting.frame = requestAnimationFrame(scrollWhileSorting);
  }
  positionCard();
}

function endSort(drop) {
  const session = sorting;
  if (!session) return;
  sorting = undefined;
  clearTimeout(session.holdTimer);
  if (!session.floating) return;
  const { row, rows, gap, floating, frame } = session;
  const order = [...gap.parentElement.children].filter(item => item !== row && (item === gap || item.hasAttribute('data-sortable')));
  const target = rows[order.indexOf(gap)];
  cancelAnimationFrame(frame);
  gap.remove();
  floating.remove();
  row.hidden = false;
  document.body.classList.remove('sorting-cards');
  if (drop && target && target !== row) {
    const tasks = editView() ? draft.tasks : remainingTasks(state.plan);
    moveTask(row.dataset.row, tasks.findIndex(task => task.id === target.dataset.row));
  }
}

app.addEventListener('pointerdown', event => {
  if (event.pointerType === 'touch' || event.button !== 0 || !event.isPrimary) return;
  const row = sortCandidate(event);
  if (!row) return;
  event.preventDefault();
  app.setPointerCapture(event.pointerId);
  beginSort(row, event.pointerId, event.clientX, event.clientY);
});

app.addEventListener('pointermove', event => {
  if (sorting?.key !== event.pointerId) return;
  if (sorting.floating || Math.abs(event.clientY - sorting.y) >= 4) moveCard(event.clientY);
});

for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  app.addEventListener(name, event => {
    if (sorting?.key === event.pointerId) endSort(name === 'pointerup');
  });
}

app.addEventListener('touchstart', event => {
  if (event.touches.length !== 1) {
    endSort(false);
    return;
  }
  const row = sortCandidate(event);
  if (!row) return;
  const touch = event.changedTouches[0];
  beginSort(row, `touch-${touch.identifier}`, touch.clientX, touch.clientY);
  sorting.holdTimer = setTimeout(() => {
    sorting.held = true;
    moveCard(sorting.y);
  }, 180);
}, { passive: true });

app.addEventListener('touchmove', event => {
  if (!sorting) return;
  const touch = [...event.changedTouches].find(item => sorting.key === `touch-${item.identifier}`);
  if (!touch) return;
  const distance = Math.hypot(touch.clientX - sorting.x, touch.clientY - sorting.y);
  if (!sorting.held) {
    if (distance >= 8) endSort(false);
    return;
  }
  if (!event.cancelable) {
    endSort(false);
    return;
  }
  event.preventDefault();
  if (sorting.floating || distance >= 4) moveCard(touch.clientY);
}, { passive: false });

for (const name of ['touchend', 'touchcancel']) {
  app.addEventListener(name, event => {
    if ([...event.changedTouches].some(touch => sorting?.key === `touch-${touch.identifier}`)) {
      endSort(name === 'touchend');
    }
  });
}

app.addEventListener('contextmenu', event => {
  if (sorting?.held) event.preventDefault();
});

app.addEventListener('keydown', event => {
  if (event.key === 'Escape' && sorting) endSort(false);
  const row = event.target.closest('[data-sortable]');
  if (event.target !== row || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key) || busy) return;
  event.preventDefault();
  const tasks = editView() ? draft.tasks : remainingTasks(state.plan);
  const index = tasks.findIndex(task => task.id === row.dataset.row);
  moveTask(row.dataset.row, index + (event.key === 'ArrowUp' ? -1 : 1));
  app.querySelector(`[data-row="${row.dataset.row}"]`)?.focus();
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    updateClock();
    if (dirty) void flush();
    else void refresh();
  } else {
    resumed = true;
    effect = undefined;
  }
});
window.addEventListener('pageshow', event => {
  if (event.persisted) {
    resumed = true;
    effect = undefined;
  }
  void refresh();
});
window.addEventListener('online', () => dirty ? void flush() : void refresh());
setInterval(updateClock, 1000);
setInterval(() => { if (!document.hidden) void refresh(); }, 3500);
void refresh();
requestAnimationFrame(animateCourse);
