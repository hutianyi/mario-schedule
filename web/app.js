import { MINUTE, HIT_DURATION, HURRY_SOUND_DELAY, FLAG_CLIMB_END, FLAG_DURATION, STAR_DURATION, DINNER, BATH, actualMs, buildPlan, completionFeedback, completionWasUndone, forecast, gameGoalNotice, isBreak, newCourseEffect, planSteps, remainingTasks, runnerPace, withEyeBreaks } from './schedule.js';
import { drawCourse, waitForBrickImpact } from './course.js';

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
let sorting;
let customOpen = false;
let wizard;
let settingsOpen = false;
let effect;
let taskAudio;
const taskSoundBuffers = new Map();
const celebrationSounds = ['/smb_stage_clear.wav', '/smb_world_clear.wav'];
let flagRenderTimer;
let undoTimer;
let completionAudio;
let playingFlagSound = false;
let playingStar;
let resumed = false;
let lastPaint = 0;
let draftConflictDay;

const fixedTask = task => state.plan.format === 2 && [DINNER, BATH].includes(task.id);
const lockedBath = task => state.plan.format === 2 && task.id === BATH;
const isWashTask = task => task.name === '洗漱';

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
  const undone = completionWasUndone(state, next);
  if (undone) {
    completionAudio?.abort();
    playingFlagSound = false;
  }
  if (undone || state?.day !== next.day || resumed || document.hidden || connection.dataset.online !== 'true') effect = undefined;
  else effect = newCourseEffect(state, next, performance.now()) ?? effect;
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
    if (!state || next.day !== state.day || next.revision !== state.revision ||
        next.canChooseRoutines !== state.canChooseRoutines) {
      if (state && next.plan.phase !== state.plan.phase) editing = false;
      accept(next);
      draft = undefined;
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
  return { ...state, plan: draft, deadlineAt: Date.parse(`${state.day}T${draft.deadline}:00+08:00`) };
}

function validDraft() {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(draft.deadline) && Number.isInteger(draft.gameLimit) &&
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

async function prepareTaskAudio() {
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!Audio) return false;
  try {
    taskAudio ??= new Audio();
    const resume = taskAudio.resume();
    const timeout = AbortSignal.timeout(2000);
    await Promise.race([resume, new Promise(resolve => timeout.addEventListener('abort', resolve, { once: true }))]);
    return taskAudio.state === 'running';
  } catch {
    // Audio can be blocked by the browser. The completion still works.
    return false;
  }
}

function loadTaskSound(file) {
  if (!taskSoundBuffers.has(file)) {
    const buffer = fetch(file, { signal: AbortSignal.timeout(5000) }).then(response => {
      if (!response.ok) throw new Error('任务音效加载失败');
      return response.arrayBuffer();
    }).then(bytes => taskAudio.decodeAudioData(bytes)).catch(() => {
      taskSoundBuffers.delete(file);
    });
    taskSoundBuffers.set(file, buffer);
  }
  return taskSoundBuffers.get(file);
}

function playTaskSound(buffer, when, duration = buffer.duration, signal) {
  const source = taskAudio.createBufferSource();
  source.buffer = buffer;
  source.connect(taskAudio.destination);
  source.start(when, 0, duration);
  if (signal) {
    const stop = () => source.stop();
    signal.addEventListener('abort', stop, { once: true });
    source.addEventListener('ended', () => signal.removeEventListener('abort', stop), { once: true });
  }
  return source;
}

async function cueFlagSound(audioReady, day, completion, signal) {
  if (!taskAudio) return;
  const [ready, flagpole] = await Promise.all([audioReady, loadTaskSound('/flagpole.wav')]);
  if (!ready || !flagpole || signal?.aborted || document.hidden || state.day !== day || taskAudio.state !== 'running') return;

  const climbEnds = completion && !matchMedia('(prefers-reduced-motion: reduce)').matches
    ? completion.since + FLAG_CLIMB_END : 0;
  const flagStart = taskAudio.currentTime + Math.max(0, climbEnds - performance.now()) / 1000;
  await new Promise(resolve => {
    const source = playTaskSound(flagpole, flagStart, flagpole.duration, signal);
    const stopIfInterrupted = () => {
      if (taskAudio.state !== 'running') {
        source.stop();
        finish();
      }
    };
    function finish() {
      taskAudio.removeEventListener('statechange', stopIfInterrupted);
      resolve();
    }
    source.onended = finish;
    taskAudio.addEventListener('statechange', stopIfInterrupted);
  });
}

async function playCelebrationSound(day, ready) {
  if (!taskAudio || document.hidden) return;
  const [sounds, audioReady] = await Promise.all([
    Promise.all(celebrationSounds.map(loadTaskSound)), ready
  ]);
  const available = sounds.filter(Boolean);
  if (!audioReady || !available.length || document.hidden || state.day !== day || taskAudio.state !== 'running') return;
  const buffer = available[Math.floor(Math.random() * available.length)];
  playTaskSound(buffer, taskAudio.currentTime);
}

async function playFlagSequence(audioReady, signal) {
  const { day } = state;
  const flagEffect = recentEffect();
  playingStar?.stop();
  playingFlagSound = true;
  try {
    await cueFlagSound(audioReady, day, flagEffect?.flag ? flagEffect : undefined, signal);
  } finally {
    if (!signal?.aborted) {
      playingFlagSound = false;
      if (state.day === day) render();
    }
  }
}

async function cueCompletionSounds(taskId, audioReady, signal) {
  const completion = recentEffect();
  const { day, plan, now } = state;
  const task = plan.tasks.find(item => item.id === taskId);
  const pace = runnerPace(state, now);
  const feedback = plan.phase === 'active' && completion?.id === taskId
    ? completionFeedback(plan, task, pace) : null;
  const hurry = pace.tone === 'behind';
  if (hurry || plan.flag || plan.phase !== 'active') playingStar?.stop();
  const hitSoundFile = { coin: '/coin.wav', star: '/star.mp3' }[feedback];
  if ((!hitSoundFile && !hurry) || !taskAudio) return;

  const hitSound = hitSoundFile ? loadTaskSound(hitSoundFile) : undefined;
  const hurrySound = hurry ? loadTaskSound('/hurryup.wav') : undefined;
  const impactPainted = completion?.id === taskId
    ? waitForBrickImpact(completion.since, () => lastPaint, () => !document.hidden && recentEffect() === completion)
    : true;
  if (!await audioReady || !await impactPainted) return;

  const canPlay = () => !signal.aborted && !document.hidden && state.day === day && taskAudio.state === 'running';
  const hurryStart = taskAudio.currentTime + HURRY_SOUND_DELAY / 1000;
  let hitSoundEnd = 0;
  const hitBuffer = await hitSound;
  if (hitBuffer && canPlay() && recentEffect() === completion) {
    const hitStart = taskAudio.currentTime;
    if (feedback === 'star') {
      const secondsOfStar = (task.finishedAt + STAR_DURATION - currentTime()) / 1000;
      if (secondsOfStar > 0) {
        playingStar?.stop(hitStart);
        const source = playTaskSound(hitBuffer, hitStart, Math.min(hitBuffer.duration, secondsOfStar), signal);
        playingStar = source;
        source.onended = () => {
          if (playingStar === source) playingStar = undefined;
        };
      }
    } else {
      playTaskSound(hitBuffer, hitStart, hitBuffer.duration, signal);
      hitSoundEnd = hitStart + hitBuffer.duration;
    }
  }
  const hurryBuffer = await hurrySound;
  if (hurryBuffer && canPlay()) {
    playTaskSound(hurryBuffer, Math.max(hurryStart, hitSoundEnd, taskAudio.currentTime), hurryBuffer.duration, signal);
  }
}

async function perform(action, fields = {}) {
  const closesDay = action === 'gameStart' || action === 'finish';
  if (busy || ((closesDay || action === 'reward') && (playingFlagSound || flagAnimationRemaining()))) return;
  busy = true;
  const endsTasks = (action === 'complete' && remainingTasks(state.plan).length === 1) ||
    (action === 'start' && (draft ?? state.plan).tasks.length === 0);
  const audioReady = action === 'complete' || endsTasks || closesDay ? prepareTaskAudio() : undefined;
  if (taskAudio && (closesDay || endsTasks)) {
    celebrationSounds.forEach(file => void loadTaskSound(file));
  }
  try {
    if (dirty || request) {
      if (!await flush()) return;
    }
    const hadFlag = state.plan.flag;
    accept(await send({ action, ...fields }));
    const completionSignal = action === 'complete' ? (completionAudio = new AbortController()).signal : undefined;
    if (state.plan.flag && !hadFlag) {
      editing = false;
      void playFlagSequence(audioReady, completionSignal);
    } else if (action === 'complete') void cueCompletionSounds(fields.id, audioReady, completionSignal);
    if (action === 'setup') wizard = undefined;
    if (action === 'save' || action === 'defaults') settingsOpen = false;
    if (action === 'start' || action === 'finish') editing = false;
    draft = undefined;
    announce('');
    render();
    if (action === 'undoComplete') {
      app.querySelector('[data-action="complete"]')?.focus();
      announce('已撤销完成，继续计时。');
    }
    if (closesDay && app.querySelector('.celebration')) void playCelebrationSound(state.day, audioReady);
    if (closesDay || action === 'reward' || (action === 'complete' && state.plan.phase === 'done')) {
      app.querySelector('[data-finish-heading]')?.focus();
    }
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
    if (action === 'undoComplete') void refresh();
  }
}

function dateLabel() {
  const [, month, day] = state.day.split('-').map(Number);
  const weekday = ['日', '一', '二', '三', '四', '五', '六'][new Date(`${state.day}T12:00:00Z`).getUTCDay()];
  return `${month}月${day}日 星期${weekday}`;
}

function header(actions = '') {
  const settings = settingsOpen
    ? '<button class="secondary page-settings" data-action="close-settings">返回</button>'
    : '<button class="secondary page-settings" data-action="settings">设置</button>';
  return `<header class="page-title"><h1>${dateLabel()} <time data-now></time></h1>
    ${actions ? `<div class="page-actions">${actions}</div>` : ''}${settings}</header>`;
}

function settingsInput(key, label, type, value, min = 0) {
  const limits = type === 'number' ? `min="${min}" max="720" step="1" inputmode="numeric"` : '';
  return `<label>${label}<span class="input-unit"><input name="${key}" type="${type}" value="${safe(value)}" ${limits} required>${type === 'number' ? '<span>分钟</span>' : ''}</span></label>`;
}

function defaultTaskRow({ name = '', minutes = 0 } = {}) {
  return `<div class="default-task">
    <label>任务名称<input name="extraName" value="${safe(name)}" maxlength="32" required></label>
    <label>小时<input name="extraHours" type="number" min="0" max="12" step="1" inputmode="numeric" value="${Math.floor(minutes / 60)}" required></label>
    <label>分钟<input name="extraMinutes" type="number" min="0" max="59" step="1" inputmode="numeric" value="${minutes % 60}" required></label>
    <button class="remove" type="button" data-action="remove-default-task" aria-label="删除默认任务">×</button>
  </div>`;
}

function wizardStepCount() {
  return planSteps.length + (state.canChooseRoutines ? 1 : 0);
}

function wizardPage() {
  if (!wizard) {
    return `${header()}<section class="panel entry"><button class="primary big" data-action="wizard">开始计划 <span aria-hidden="true">▶</span></button></section>`;
  }
  const [key, label, type] = planSteps[wizard.index] ?? [];
  const total = wizardStepCount();
  const last = wizard.index === total - 1;
  const fields = key ? settingsInput(key, label, type, wizard.values[key]) :
    `<fieldset class="wizard-routines">
      <legend>今晚安排哪些生活事项？</legend>
      <label><input type="checkbox" name="includeDinner" ${wizard.values.includeDinner ? 'checked' : ''}>吃饭</label>
      <label><input type="checkbox" name="includeBath" ${wizard.values.includeBath ? 'checked' : ''}>洗漱</label>
    </fieldset>`;
  return `${header()}<form class="panel wizard" id="wizard-form">
    <div class="wizard-progress"><span>${wizard.index + 1} / ${total}</span>
      <progress value="${wizard.index + 1}" max="${total}" aria-label="计划确认进度"></progress></div>
    ${fields}
    <div class="form-actions"><button class="secondary" type="button" data-action="wizard-back">${wizard.index ? '上一步' : '返回'}</button>
      <button class="primary" type="submit">${last ? '生成计划' : '下一步 ▶'}</button></div>
  </form>`;
}

function settingsPage() {
  const plan = state.plan;
  const defaults = state.defaults;
  const canEditTonight = !wizard && ['draft', 'active'].includes(plan.phase) && !plan.flag && plan.gameStartedAt === null;
  return `${header()}
  ${canEditTonight ? `<section class="panel settings-block"><h2>今晚的时间</h2>
    <form id="today-settings">
      <div class="settings-rows">
        ${settingsInput('deadline', '结束时间', 'time', plan.deadline)}
        ${settingsInput('game', '今天计划游戏时间', 'number', plan.gameLimit)}
      </div>
      <button class="primary" type="submit">保存今晚的时间</button>
    </form>
  </section>` : ''}
  <section class="panel settings-block"><h2>每天的默认时间</h2>
    <form id="default-settings">
      <div class="settings-rows">
        ${settingsInput('deadline', '结束时间', 'time', defaults.deadline)}
        <div class="settings-pair">${settingsInput('dinner', '吃饭时长', 'number', defaults.dinner ?? 45, 1)}
        ${settingsInput('bath', '洗漱时长', 'number', defaults.bath ?? 15, 1)}</div>
        ${planSteps.slice(1).map(([key, label, type]) =>
          settingsInput(key, key === 'game' ? '游戏时间' : label, type, defaults[key])).join('')}
      </div>
      <div class="default-tasks" id="default-tasks">${(defaults.extraTasks ?? []).map(task => defaultTaskRow(task)).join('')}</div>
      <div class="form-actions settings-actions">
        <button class="secondary" type="button" data-action="add-default-task">＋ 增加默认任务</button>
        <button class="primary" type="submit">保存默认时间</button>
      </div>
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
    <canvas id="course" role="img" aria-label="像素小跑者的任务路线"></canvas>
    <div class="course-info"><span data-count></span>${state.plan.format === 2 ? '' : '<span data-goal></span>'}</div>
  </section>`;
}

function sortableRow(enabled) {
  return enabled ? 'data-sortable tabindex="0" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"' : '';
}

function taskCard(task, { editable = false, movable = false, current = false, complete = false, latest = false } = {}) {
  const fixed = fixedTask(task);
  const caption = complete ? `用时 ${duration(task.elapsedMs)}` :
    current ? '现在做这项' : task.autoFor ? '自动安排' : kinds[task.kind];
  return `<li class="task-card task-row ${task.kind}${complete ? ' is-complete' : ''}${latest ? ' just-completed' : ''}${current ? ' is-current' : ''}" data-row="${task.id}" ${sortableRow(movable)}>
    <div class="task-name"><strong>${complete ? '<span aria-hidden="true">✓ </span>' : ''}${safe(task.name)}</strong><small>${caption}</small></div>
    ${editable && !fixed
      ? `<label class="estimate"><input aria-label="${safe(task.name)}预计分钟数" type="number" inputmode="numeric" min="1" max="720" step="1" value="${task.minutes ?? ''}" data-minutes="${task.id}"><span>分钟</span></label>`
      : `<span class="planned">${task.minutes} 分钟</span>`}
    ${editable && movable && !fixed ? `<button type="button" class="remove" data-action="remove" data-id="${task.id}" aria-label="删除${safe(task.name)}">×</button>` : ''}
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
    ${start}`)}
  ${coursePanel()}
  <section class="panel tasks-panel">
    <div class="section-head"><h2>今晚的顺序</h2><span>按住卡片，上下拖动</span></div>
    <ol class="task-list" id="edit-tasks">${editTasks()}</ol>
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

function undoCompletionControl() {
  const undo = state.plan.undoCompletion;
  if (state.plan.phase !== 'active' || !undo || currentTime() >= undo.expiresAt) return '';
  const task = state.plan.tasks.find(item => item.id === undo.taskId);
  return `<div class="undo-completion" data-undo-completion>
    <span role="status">已完成 ${safe(task.name)}</span>
    <button type="button" class="secondary" data-action="undoComplete" data-token="${undo.token}">撤销</button>
  </div>`;
}

function rewardDialog(flag, undo) {
  if (flag?.tier !== 'top' || flag.choice) return '';
  const amounts = state.rewardAmounts;
  return `<dialog class="reward-dialog panel" id="reward-dialog" aria-labelledby="reward-title">
      <div class="pixel-star" aria-hidden="true"></div>
      <h2 id="reward-title">旗杆登顶！</h2><p>挑一份你喜欢的奖励</p>
      <div class="reward-options">
        <button class="reward-option game-option" data-action="reward" data-choice="game"><strong>+${amounts.game} 分钟</strong><span>游戏积分奖励</span></button>
        <button class="reward-option money-option" data-action="reward" data-choice="money"><strong>+${amounts.money} 元</strong><span>零花钱</span></button>
      </div>
      ${undo}
      <p class="field-error" data-reward-error role="alert" hidden></p>
    </dialog>`;
}

function rewardTicket(flag) {
  if (!flag?.choice) return '';
  const title = flag.choice === 'game' ? `游戏积分奖励 +${flag.amount ?? 5} 分钟` :
    `零花钱 +${flag.amount ?? 3} 元`;
  return `<div class="reward-ticket"><p>${dateLabel()} · 兑换凭证</p><strong>${title}</strong>
    <p>给爸爸妈妈看，就可以兑换奖励。</p></div>`;
}

function live(waitingForFlag) {
  const plan = state.plan;
  const tasks = remainingTasks(plan);
  const completed = plan.tasks.filter(task => task.finishedAt !== null);
  const [current] = tasks;
  const done = plan.phase === 'done';
  const locked = plan.flag || done || !current;
  const awaitingReward = plan.flag?.tier === 'top' && !plan.flag.choice;
  const ticket = rewardTicket(plan.flag);
  let hero;
  if (done) {
    hero = `<div class="pixel-star" aria-hidden="true"></div>
      <h2 tabindex="-1" data-finish-heading>今天完成啦！</h2><p class="celebration-message">Mario，你真棒！明天继续加油！</p>
      ${ticket}`;
  } else if (current) {
    hero = `<h2>${safe(current.name)}</h2>
      <p class="elapsed" data-elapsed></p><button class="primary big" data-action="complete" data-id="${current.id}">做完了 ✓</button>
      ${isBreak(current) || isWashTask(current) ? '' : '<details class="plan-comparison"><summary>查看原计划</summary><p data-comparison-times></p></details>'}`;
  } else if (awaitingReward) {
    hero = '<h2>登上旗杆顶端！</h2>';
  } else {
    const canPlay = forecast(state, currentTime()).game > 0;
    hero = `<h2 class="game-invitation-heading" tabindex="-1" data-finish-heading>${ticket ? '奖励到手！' : canPlay ? '去玩游戏吧！' : '今天的任务都做完啦！'}</h2>${ticket}
      <div class="form-actions" data-game-invitation><button class="primary big" data-action="${canPlay ? 'gameStart' : 'finish'}"${waitingForFlag ? ' disabled' : ''}>${canPlay ? '开始游戏' : '完成今天'}</button></div>`;
  }
  const allowRest = !done && current && !lockedBath(current) && !['eye', 'rest'].includes(current.kind);
  const movable = tasks.slice(1).filter(task => !lockedBath(task)).length > 1;
  const undo = undoCompletionControl();
  const heroPanel = `<section class="hero panel${done ? ' celebration' : ''}" aria-label="当前安排">${hero}
    ${awaitingReward && !waitingForFlag ? '' : undo}</section>`;
  const completedList = `<ol class="task-list">${completed.map(task => taskCard(task, {
    complete: true, latest: recentEffect()?.id === task.id
  })).join('')}</ol>`;
  return `${header(locked ? '' : '<button class="secondary" data-action="edit">编辑任务</button>')}
  ${done && !waitingForFlag ? heroPanel : ''}
  ${coursePanel()}
  ${done ? '' : heroPanel}
  ${allowRest ? '<button class="secondary rest-button" data-action="rest">先休息 · 5 分钟</button>' : ''}
  ${tasks.length > 1 ? `<section class="panel tasks-panel">
    <div class="section-head"><h2>接下来</h2>${movable ? `<button class="text-button" data-action="queue">${reordering ? '完成调整' : '调整顺序'}</button>` : ''}</div>
    <ol class="task-list">${tasks.slice(1).map(task => taskCard(task, { movable: reordering && !lockedBath(task) })).join('')}</ol>
  </section>` : ''}
  ${completed.length ? (done
    ? `<details class="panel tasks-panel completed"><summary>查看已完成的 ${completed.length} 项任务</summary>${completedList}</details>`
    : `<section class="panel tasks-panel completed"><h2>已完成 · ${completed.length} 项</h2>${completedList}</section>`) : ''}
  ${rewardDialog(plan.flag, undo)}`;
}

function recentEffect() {
  const duration = effect?.flag ? FLAG_DURATION : HIT_DURATION;
  return effect && performance.now() - effect.since < duration ? effect : undefined;
}

function flagAnimationRemaining() {
  const completion = state.plan.flag && recentEffect();
  return completion?.flag && !matchMedia('(prefers-reduced-motion: reduce)').matches
    ? Math.max(0, completion.since + FLAG_DURATION - performance.now()) : 0;
}

function render() {
  endSort(false);
  clearTimeout(flagRenderTimer);
  clearTimeout(undoTimer);
  const flagDelay = flagAnimationRemaining();
  const waitingForFlag = playingFlagSound || flagDelay > 0;
  app.setAttribute('aria-busy', 'false');
  app.innerHTML = settingsOpen ? settingsPage() :
    wizard || state.plan.phase === 'new' ? wizardPage() : editView() ? editor() : live(waitingForFlag);
  if (flagDelay) flagRenderTimer = setTimeout(render, flagDelay);
  updateClock();
  if (app.querySelector('[data-undo-completion]')) {
    undoTimer = setTimeout(hideExpiredUndo, Math.max(0, state.plan.undoCompletion.expiresAt - currentTime()));
  }
  paintCourse(performance.now());
  if (!waitingForFlag) document.querySelector('#reward-dialog')?.showModal();
}

function hideExpiredUndo() {
  if (currentTime() < state.plan.undoCompletion?.expiresAt) return;
  app.querySelectorAll('[data-undo-completion]').forEach(control => { control.hidden = true; });
}

function updateScheduleAlert(plan, result) {
  const banner = app.querySelector('[data-schedule-alert]');
  if (!banner) return;
  const notice = gameGoalNotice(plan, result);
  banner.hidden = !notice;
  if (!notice) return;

  const planning = plan.phase === 'draft';
  const conflict = result.short > 0 || result.gameGap > 0;
  if (planning && conflict) draftConflictDay = state.day;
  banner.dataset.tone = planning && !conflict && draftConflictDay === state.day ? 'resolved' : notice.tone;
  banner.querySelector('[data-adjust-plan]').hidden = !planning || !conflict;
  for (const [selector, text] of [['[data-alert-title]', notice.title], ['[data-alert-detail]', notice.detail ?? '']]) {
    const element = banner.querySelector(selector);
    if (element.textContent !== text) element.textContent = text;
  }
}

function updateClock() {
  if (!state) return;
  hideExpiredUndo();
  const view = editView() ? editSnapshot() : state;
  const now = currentTime();
  const result = forecast(view, now);
  const set = (selector, value) => {
    const element = app.querySelector(selector);
    if (element) element.textContent = value;
  };
  set('[data-now]', time.format(now));
  const start = app.querySelector('[data-action="start"]');
  if (start) {
    const label = state.canChooseRoutines && view.plan.format === 2 && !view.plan.tasks.length
      ? '前往旗杆 ▶' : '开始做任务 ▶';
    if (start.textContent !== label) start.textContent = label;
  }
  const plan = state.plan;
  updateScheduleAlert(view.plan, result);
  if (app.querySelector('[data-comparison-times]')) {
    const { target, estimatedFinish } = runnerPace(state, now, result);
    const difference = estimatedFinish - target;
    const change = Math.abs(difference) < MINUTE ? '' :
      ` · ${difference > 0 ? '比原计划晚约' : '比原计划早约'} ${duration(Math.abs(difference))}`;
    set('[data-comparison-times]', `原定 ${time.format(target)} 完成 · 预计 ${time.format(estimatedFinish)} 完成${change}`);
  }
  const doneCount = view.plan.tasks.filter(task => task.finishedAt !== null).length +
    (draft && editView() ? plan.tasks.filter(task => task.finishedAt !== null).length : 0);
  const total = view.plan.tasks.length + (draft && editView() ? plan.tasks.filter(task => task.finishedAt !== null).length : 0);
  set('[data-count]', `${doneCount} / ${total} 项`);
  set('[data-goal]', `截止 ${view.plan.deadline}`);
  const [current] = remainingTasks(plan);
  if (current) set('[data-elapsed]', `已用 ${duration(actualMs(current, now))} · 预计 ${current.minutes} 分钟`);
  const gameButton = app.querySelector('[data-game-invitation] [data-action="gameStart"]');
  if (gameButton && result.game <= 0) {
    gameButton.dataset.action = 'finish';
    gameButton.textContent = '完成今天';
    if (!plan.flag?.choice) set('[data-finish-heading]', '今天的任务都做完啦！');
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
    wizard = { index: 0, values: { ...state.defaults, includeDinner: true, includeBath: true } };
    render();
  } else if (action === 'wizard-back') {
    if (wizard.index) wizard.index--;
    else wizard = undefined;
    render();
  } else if (action === 'settings' || action === 'close-settings') {
    if (action === 'settings' && !await flush()) return;
    settingsOpen = action === 'settings';
    render();
    app.querySelector('.page-settings')?.focus();
  } else if (action === 'add-default-task') {
    const list = app.querySelector('#default-tasks');
    list.insertAdjacentHTML('beforeend', defaultTaskRow());
    list.lastElementChild.querySelector('input').focus();
  } else if (action === 'remove-default-task') {
    const row = button.closest('.default-task');
    const next = row.nextElementSibling?.querySelector('input');
    row.remove();
    (next ?? app.querySelector('[data-action="add-default-task"]')).focus();
  } else if (action === 'undoComplete') {
    void perform(action, { token: Number(button.dataset.token) });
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
  const input = event.target;
  if (wizard && input.form?.id === 'wizard-form') {
    wizard.values[input.name] = input.type === 'checkbox' ? input.checked : input.value;
  }
});

app.addEventListener('submit', async event => {
  const form = event.target;
  event.preventDefault();
  if (busy) return;
  if (form.id === 'wizard-form') {
    const [key, , type] = planSteps[wizard.index] ?? [];
    if (key) {
      const value = form.elements[key].value;
      wizard.values[key] = type === 'number' ? Number(value) : value;
    } else {
      wizard.values.includeDinner = form.elements.includeDinner.checked;
      wizard.values.includeBath = form.elements.includeBath.checked;
    }
    if (wizard.index < wizardStepCount() - 1) {
      wizard.index++;
      render();
      document.querySelector('#wizard-form input').focus();
    } else {
      const { deadline, game, includeDinner, includeBath } = wizard.values;
      await perform('setup', { deadline, gameLimit: game, includeDinner, includeBath,
        tasks: buildPlan(wizard.values, newTask, time.format(currentTime())) });
    }
    return;
  }
  const fields = new FormData(form);
  if (form.id === 'default-settings' || form.id === 'today-settings') {
    const isDefault = form.id === 'default-settings';
    const hours = fields.getAll('extraHours');
    const minutes = fields.getAll('extraMinutes');
    const extraTasks = fields.getAll('extraName').map((name, index) => ({
      name: name.trim(), minutes: Number(hours[index]) * 60 + Number(minutes[index])
    }));
    for (const key of ['extraName', 'extraHours', 'extraMinutes']) fields.delete(key);
    const settings = Object.fromEntries([...fields].map(([key, value]) =>
      [key, key === 'deadline' ? value : Number(value)]));
    const saved = isDefault
      ? await perform('defaults', { ...settings, extraTasks })
      : await perform('save', { ...draftFromPlan(), ...settings, gameLimit: settings.game });
    if (saved) announce(isDefault ? '已保存每天的默认时间。' : '已保存今晚的时间。');
    return;
  }
  if (form.id !== 'custom-task') return;
  const name = fields.get('name').trim();
  if (!name || (state.plan.format === 2 && ['吃饭', '洗漱'].includes(name))) {
    announce(name ? '请在生成计划时选择是否安排吃饭和洗漱。' : '请填写任务名称。');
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
