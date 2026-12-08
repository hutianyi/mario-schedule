import { actualMs, HIT_DURATION, isBreak, MINUTE } from './schedule.js';

const runner = [
  '.....IIIIII.....',
  '...IIOOOOOOI....',
  '...IOOHOOOOII...',
  '..IIOOHHOOOOWI..',
  '..IIIIIIIIIIII..',
  '...IKSSSSIS.....',
  '...IKSSSSSSI....',
  '...IKSSSSSSI....',
  '....ISSAAI......',
  '...IIOOOOI......',
  '..IOTTTTOOI.....',
  '..IOTTHTOOTWI...',
  '..IOTTTTOIWWI...',
  '...ITTTTTIII....',
  '....ITTITI......'
];
const boots = [
  ['....ITTTTI......', '....IIIBBI......', '......IBBBI.....', '......IIIII.....'],
  ['...ITIIITI......', '..IBBI..ITTI....', '..III....IBBBI..', '.........IIIII..'],
  ['....ITTTI.......', '....IBITI.......', '...IBBIBBI......', '...III.III......']
];
const jumpBoots = ['...ITI..TTI.....', '..IBBI..IBBI....', '..III...IIII....', '................'];
const runnerHeight = runner.length + boots[0].length;
const star = ['....X....', '....X....', '...XXX...', 'XXXXXXXXX', '.XXXXXXX.',
  '..XXXXX..', '..XXXXX..', '.XXX.XXX.', '.X.....X.'];
const smallStar = ['...X...', '...X...', 'XXXXXXX', '.XXXXX.', '..XXX..', '.XX.XX.', '.X...X.'];
const smallStarOffsets = [[6, -8], [-15, -7], [9, 10], [-15, 10]];
const sweatDrop = ['..D..', '.DWD.', '.DWW.', 'DWBCD', 'DBBCD', '.DDD.'];
const sweatColors = { D: '#275178', B: '#66d6f5', C: '#a8efff', W: '#effdff' };
const colors = {
  I: '#252139', O: '#e77535', H: '#ffb451', S: '#ffd09e', K: '#694450',
  A: '#cd795e', W: '#fff3ce', T: '#378c87', B: '#614258'
};
const starPalettes = [
  { I: '#603529', O: '#ffc83d', H: '#fff38f', S: '#ffe1a3', K: '#915a3c',
    A: '#e38c4f', W: '#fff8d2', T: '#ffab48', B: '#dd8341' },
  { I: '#51305f', O: '#ff88c4', H: '#ffcaef', S: '#ffe0ee', K: '#954e83',
    A: '#e483aa', W: '#fff2fd', T: '#d5a0ff', B: '#b27ae2' },
  { I: '#234b61', O: '#64e3e1', H: '#befff4', S: '#d0ffea', K: '#477b84',
    A: '#7ecdae', W: '#eaffff', T: '#83f0ad', B: '#55c7a3' }
];
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

function fill(ctx, color, x, y, width, height) {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(width), Math.round(height));
}

function pixels(ctx, matrix, x, y, palette) {
  matrix.forEach((line, row) => [...line].forEach((pixel, col) => {
    if (palette[pixel]) fill(ctx, palette[pixel], x + col, y + row, 1, 1);
  }));
}

function drawSweat(ctx, x, y, frame) {
  if (reducedMotion.matches) {
    pixels(ctx, sweatDrop, x + 8, y - 3, sweatColors);
    pixels(ctx, sweatDrop, x - 12, y + 3, sweatColors);
    return;
  }

  // Alternate sides so each drop leaves the head before falling past the shoulder.
  const cycle = 900;
  for (let index = 0; index < 4; index++) {
    const fall = ((frame + index * cycle / 4) % cycle) / cycle;
    const front = index % 2 === 0;
    if (fall < .88) {
      const dropX = front ? x + 6 + 7 * fall : Math.max(0, x - 10 - 6 * fall);
      pixels(ctx, sweatDrop, dropX, y - 1 + 15 * fall * fall, sweatColors);
    }
  }
}

function landscape(ctx, width, height) {
  const ground = height - 10;
  fill(ctx, '#5893d1', 0, 0, width, height);
  fill(ctx, '#71add9', 0, 19, width, height - 19);
  fill(ctx, '#99cce4', 0, 34, width, height - 34);
  for (let x = 15; x < width - 24; x += 77) {
    fill(ctx, '#a5cfe7', x + 2, 14, 25, 3);
    fill(ctx, '#e4f1f3', x, 11, 26, 4);
    fill(ctx, '#e4f1f3', x + 6, 7, 13, 5);
  }
  for (let x = -14; x < width; x += 59) {
    fill(ctx, '#578aa2', x, ground - 7, 44, 7);
    fill(ctx, '#578aa2', x + 6, ground - 12, 32, 6);
    fill(ctx, '#679db2', x + 12, ground - 17, 19, 6);
    fill(ctx, '#83b7c8', x + 17, ground - 20, 10, 4);
  }
  fill(ctx, '#6f4b66', 0, ground, width, 10);
  fill(ctx, '#50775d', 0, ground + 1, width, 3);
  fill(ctx, '#a1dc81', 0, ground, width, 2);
  for (let x = 2; x < width; x += 10) {
    fill(ctx, '#99616a', x, ground + 5, 6, 1);
    fill(ctx, '#825267', x + 4, ground + 8, 4, 1);
  }
  return ground;
}

function drawBrick(ctx, x, y, complete) {
  fill(ctx, '#453b58', x - 4, y, 9, 8);
  fill(ctx, complete ? '#8095ad' : '#e29a59', x - 3, y + 1, 7, 6);
  fill(ctx, complete ? '#a5bac9' : '#ffcd85', x - 3, y + 1, 7, 1);
  fill(ctx, complete ? '#657b95' : '#ac5e56', x - 3, y + 4, 7, 1);
  fill(ctx, '#6f5367', x, y + 2, 1, 2);
  fill(ctx, '#6f5367', x - 2, y + 5, 1, 2);
  fill(ctx, '#6f5367', x + 2, y + 5, 1, 2);
}

export function drawCourse(canvas, plan, now, effect, frame, pace) {
  const width = Math.max(112, Math.round(canvas.clientWidth / 3));
  const height = 52;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const ground = landscape(ctx, width, height);
  const left = 14, flagX = width - 12;
  const track = flagX - left - 11;
  const total = plan.tasks.reduce((sum, task) => sum + task.minutes, 0) || 1;
  let timeline = 0;
  const points = plan.tasks.map(task => {
    timeline += task.minutes;
    return { task, x: left + track * timeline / total };
  });
  const finished = points.filter(({ task }) => task.finishedAt !== null);
  const current = points.find(({ task }) => task.finishedAt === null);
  const lastX = finished[finished.length - 1]?.x ?? left;
  let x = lastX;
  if (plan.phase === 'active' && current && !isBreak(current.task)) {
    const ratio = Math.min(.74, actualMs(current.task, now) / (current.task.minutes * MINUTE));
    x += (current.x - x) * ratio;
  }
  const flag = plan.flag;
  const flagY = { top: 7, middle: 16, low: 25 }[flag?.tier] ?? 7;
  fill(ctx, '#385072', flagX - 1, 6, 3, ground - 6);
  fill(ctx, '#ebeff4', flagX, 6, 1, ground - 6);
  fill(ctx, '#ead9fa', flagX - 1, 4, 3, 2);
  fill(ctx, flag ? '#ffd468' : '#aa90e0', flagX + 1, flagY, 7, 4);
  fill(ctx, flag ? '#ffd468' : '#aa90e0', flagX + 1, flagY + 4, 4, 2);
  fill(ctx, '#b0d6c6', flagX - 3, ground - 2, 7, 2);

  const age = effect ? frame - effect.since : Infinity;
  const latest = finished[finished.length - 1];
  const hit = age < HIT_DURATION && effect.id === latest?.task.id &&
    plan.phase === 'active' && plan.gameStartedAt == null && !reducedMotion.matches
    ? points.indexOf(latest) : -1;
  const hitTask = points[hit]?.task;
  const feedback = !hitTask || flag ? null : hitTask.id === pace.starId ? 'star' :
    hitTask.elapsedMs - hitTask.minutes * MINUTE >= 5 * MINUTE ? 'brick' : 'coin';
  for (const [index, point] of points.entries()) {
    if (index !== hit || age < 390 || feedback !== 'brick') {
      drawBrick(ctx, point.x, ground - 31 - (index === hit && age >= 365 && age < 510 ? 2 : 0), point.task.finishedAt !== null && (index !== hit || age >= 390));
    }
  }
  let lift = 0;
  if (flag) {
    x = flagX - 7;
    lift = Math.max(0, ground - runnerHeight - flagY);
    if (hit >= 0) lift *= Math.min(1, Math.max(0, (age - 390) / 610));
  }
  let jumping = false;
  if (hit >= 0) {
    const point = points[hit];
    const landing = flag ? flagX - 7 : point.x;
    const from = points[hit - 1]?.x ?? left;
    const enter = Math.min(1, age / 390);
    const leave = Math.min(1, Math.max(0, (age - 610) / 520));
    x = from + (point.x - from) * (.72 + .28 * enter) + (landing - point.x) * leave;
    const jump = Math.min(1, Math.max(0, (age - 198) / 380));
    lift += Math.sin(Math.PI * jump) * 8;
    jumping = jump > 0 && jump < 1;
    if (age >= 390 && age < 1080) {
      const y = Math.max(1, ground - 32 - (age - 390) / 36);
      if (feedback === 'star') pixels(ctx, star, point.x - 4, y - 5, { X: '#fff2a0' });
      if (feedback === 'coin') {
        fill(ctx, '#ffca4e', point.x - 2, y - 4, 5, 5);
        fill(ctx, '#fff1a8', point.x, y - 3, 1, 3);
      }
      if (feedback === 'brick') {
        fill(ctx, '#ffc766', point.x - 4 - (age - 390) / 90, y + 2, 2, 2);
        fill(ctx, '#ffc766', point.x + 4 + (age - 390) / 90, y + 5, 2, 2);
      }
    }
  }
  const behind = pace.tone === 'behind';
  const stride = current && plan.phase === 'active' && !isBreak(current.task) && !reducedMotion.matches
    ? Math.floor(frame / (behind ? 100 : 145)) % boots.length : 0;
  const y = ground - runnerHeight - lift;
  const hasStar = pace.starAge != null;
  const palette = hasStar
    ? starPalettes[reducedMotion.matches ? 0 : Math.floor(pace.starAge / 250) % starPalettes.length]
    : colors;
  pixels(ctx, [...runner, ...(jumping ? jumpBoots : boots[stride])], x - 8, y, palette);
  if (jumping) {
    pixels(ctx, ['.II.', 'IWWI', '.OWI', '..OI'], x + 5, y + 6, palette);
  }
  if (behind) drawSweat(ctx, x, y, frame);
  if (pace.tone === 'ahead' && !hasStar) {
    const position = reducedMotion.matches ? 0 : Math.floor(frame / 1000) % smallStarOffsets.length;
    const [offsetX, offsetY] = smallStarOffsets[position];
    const bright = reducedMotion.matches || frame % 1000 < 500;
    const starX = Math.max(0, Math.min(width - smallStar[0].length, x + offsetX));
    pixels(ctx, smallStar, starX, y + offsetY, { X: bright ? '#fff2a0' : '#af7944' });
  }
}
