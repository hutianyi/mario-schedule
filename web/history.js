const labels = {
  complete: '准时完成',
  late: '逾时完成',
  pending: '进行中',
  incomplete: '未完成',
  unplanned: '未排计划',
};

const clock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
const message = document.querySelector('#history-message');
const panel = document.querySelector('#history-panel');
const map = document.querySelector('#history-map');
const scroller = document.querySelector('#history-scroll');

function showHistory({ days, streak }) {
  document.querySelector('#history-streak').textContent = streak;
  document.querySelector('#history-total').textContent = days.filter(day => day.status === 'complete').length;

  const firstWeekday = (new Date(`${days[0].day}T00:00:00Z`).getUTCDay() + 6) % 7;
  const weekCount = Math.ceil((firstWeekday + days.length) / 7);
  const columns = Array.from({ length: weekCount }, () => {
    const week = document.createElement('div');
    week.className = 'history-week';
    const month = document.createElement('span');
    month.className = 'history-month';
    month.setAttribute('aria-hidden', 'true');
    week.append(month);
    return week;
  });

  let selected;
  const cells = days.map(({ day, status }, index) => {
    const offset = index + firstWeekday;
    const week = columns[Math.floor(offset / 7)];
    const [year, month, date] = day.split('-').map(Number);
    if (index === 0 || date === 1) {
      week.firstChild.textContent = `${month}月`;
    }
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'history-cell';
    cell.dataset.status = status;
    cell.dataset.weekday = offset % 7;
    cell.tabIndex = -1;
    cell.setAttribute('aria-pressed', 'false');
    cell.setAttribute('aria-label', `${year}年${month}月${date}日，${labels[status]}`);
    cell.addEventListener('click', () => select(index));
    cell.addEventListener('keydown', event => {
      const steps = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 };
      if (!Number.isInteger(steps[event.key])) return;
      event.preventDefault();
      const next = index + steps[event.key];
      if (cells[next]) {
        select(next);
        cells[next].focus();
      }
    });
    week.append(cell);
    return cell;
  });

  function select(index) {
    if (selected !== undefined) {
      cells[selected].tabIndex = -1;
      cells[selected].setAttribute('aria-pressed', 'false');
    }
    selected = index;
    cells[index].tabIndex = 0;
    cells[index].setAttribute('aria-pressed', 'true');
    const { day, status, deadline, finishedAt } = days[index];
    const [year, month, date] = day.split('-').map(Number);
    document.querySelector('#history-date').textContent = `${year}年${month}月${date}日`;
    document.querySelector('#history-status').textContent = labels[status];
    document.querySelector('#history-times').hidden = !deadline;
    document.querySelector('#history-deadline').textContent = deadline ?? '—';
    let finished = finishedAt == null ? '—' : clock.format(finishedAt);
    if (status === 'late' && finished === `${deadline}:00`) {
      finished += `.${String(finishedAt % 1000).padStart(3, '0')}`;
    }
    document.querySelector('#history-finished').textContent = finished;
  }

  const weekdays = document.createElement('div');
  weekdays.className = 'history-week history-weekdays';
  weekdays.setAttribute('aria-hidden', 'true');
  for (const label of ['一', '二', '三', '四', '五', '六', '日']) {
    const weekday = document.createElement('span');
    weekday.textContent = label;
    weekdays.append(weekday);
  }
  map.replaceChildren(weekdays, ...columns);
  select(days.length - 1);
  message.hidden = true;
  panel.hidden = false;
  scroller.scrollLeft = scroller.scrollWidth;
}

async function loadHistory() {
  try {
    const response = await fetch('/api/history');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    showHistory(await response.json());
  } catch {
    message.textContent = '暂时无法读取完成记录，请刷新页面重试。';
    message.hidden = false;
  }
}

loadHistory();
window.addEventListener('pageshow', event => {
  if (event.persisted) loadHistory();
});
