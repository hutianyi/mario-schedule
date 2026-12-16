#!/usr/bin/env python3
import argparse
import copy
import ipaddress
import json
import os
import re
import socket
import threading
import time
import webbrowser
from datetime import datetime, timedelta
from html import escape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent
MINUTE = 60_000
UNDO_WINDOW = 15_000
TIME_ZONE = ZoneInfo("Asia/Shanghai")
CLOCK = re.compile(r'(?:[01]\d|2[0-3]):[0-5]\d')
TASK_ID = re.compile(r'[a-zA-Z0-9_-]{1,80}')
KINDS = {'study', 'routine', 'eye', 'rest'}
DEFAULTS = dict(deadline='20:30', game=10, exercise=0,
                chinese=30, math=20, english=20, simple=15, dinner=45, bath=15, extraTasks=[])
MINUTE_DEFAULTS = ('game', 'exercise', 'chinese', 'math', 'english', 'simple')
DINNER_ID = 'fixed-dinner'
BATH_ID = 'fixed-bath'
FIXED_TASKS = {DINNER_ID: '吃饭', BATH_ID: '洗漱'}
REWARD_AMOUNTS = {'game': 5, 'money': 2}
FILES = {
    '/': ('index.html', 'text/html; charset=utf-8'),
    '/history': ('history.html', 'text/html; charset=utf-8'),
    '/history.js': ('history.js', 'text/javascript; charset=utf-8'),
    '/tv': ('tv.html', 'text/html; charset=utf-8'),
    '/tv/': ('tv.html', 'text/html; charset=utf-8'),
    '/tv.css': ('tv.css', 'text/css; charset=utf-8'),
    '/tv.js': ('tv.js', 'text/javascript; charset=utf-8'),
    '/style.css': ('style.css', 'text/css; charset=utf-8'),
    '/app.js': ('app.js', 'text/javascript; charset=utf-8'),
    '/course.js': ('course.js', 'text/javascript; charset=utf-8'),
    '/schedule.js': ('schedule.js', 'text/javascript; charset=utf-8'),
    '/coin.wav': ('coin.wav', 'audio/wav'),
    '/hurryup.wav': ('hurryup.wav', 'audio/wav'),
    '/star.mp3': ('star.mp3', 'audio/mpeg'),
    '/flagpole.wav': ('flagpole.wav', 'audio/wav'),
    '/smb_stage_clear.wav': ('smb_stage_clear.wav', 'audio/wav'),
    '/smb_world_clear.wav': ('smb_world_clear.wav', 'audio/wav'),
    '/icon.png': ('icon.png', 'image/png'),
    '/favicon.ico': ('favicon.ico', 'image/vnd.microsoft.icon'),
    '/manifest.webmanifest': ('manifest.webmanifest', 'application/manifest+json'),
}


class InputError(ValueError):
    pass


def validate(condition, message='请检查输入的内容。'):
    if not condition:
        raise InputError(message)


def integer(value, low, high):
    return type(value) is int and low <= value <= high


def deadline_settings(body):
    deadline = body.get('deadline')
    validate(isinstance(deadline, str) and CLOCK.fullmatch(deadline), '请填写有效的结束时间。')
    return {'deadline': deadline}


def timestamp(day, clock):
    return int(datetime.fromisoformat(f'{day}T{clock}').replace(tzinfo=TIME_ZONE).timestamp() * 1000)


def make_task(task_id, name, kind, minutes, auto_for=None):
    return dict(id=task_id, name=name, kind=kind, minutes=minutes, autoFor=auto_for,
                startedAt=None, elapsedMs=0, finishedAt=None)


def clean_tasks(raw):
    validate(isinstance(raw, list) and len(raw) <= 100, '今晚最多可排 100 项。')
    tasks, seen = [], set()
    for task in raw:
        validate(isinstance(task, dict))
        task_id = task.get('id')
        name = task.get('name')
        kind = task.get('kind')
        minutes = task.get('minutes')
        anchor = task.get('autoFor')
        validate(isinstance(task_id, str) and TASK_ID.fullmatch(task_id) and task_id not in seen)
        validate(isinstance(name, str) and 1 <= len(name.strip()) <= 32, '卡片名称最多 32 个字。')
        validate(isinstance(kind, str) and kind in KINDS)
        validate(integer(minutes, 1, 720), '每张卡片请输入 1 到 720 分钟。')
        validate(anchor is None or (kind == 'eye' and isinstance(anchor, str) and TASK_ID.fullmatch(anchor)))
        tasks.append(make_task(task_id, name.strip(), kind, minutes, anchor))
        seen.add(task_id)
    return tasks


def daily_defaults(body, previous):
    result = deadline_settings(body)
    for key in MINUTE_DEFAULTS:
        value = body.get(key)
        validate(integer(value, 0, 720), '分钟数要在 0 到 720 之间。')
        result[key] = value
    for key in ('dinner', 'bath'):
        value = body.get(key, previous[key])
        validate(integer(value, 1, 720), '吃饭和洗漱请输入 1 到 720 分钟。')
        result[key] = value
    extra = body.get('extraTasks', previous['extraTasks'])
    validate(isinstance(extra, list) and len(extra) <= 89, '最多可保存 89 项自定义默认任务。')
    result['extraTasks'] = []
    for task in extra:
        validate(isinstance(task, dict))
        name, minutes = task.get('name'), task.get('minutes')
        validate(isinstance(name, str) and 1 <= len(name.strip()) <= 32, '任务名称请输入 1 到 32 个字。')
        name = name.strip()
        validate(name not in {'吃饭', '洗漱'}, '请在吃饭和洗漱这一行设置时长。')
        validate(integer(minutes, 1, 720), '自定义任务时长需在 1 分钟到 12 小时之间。')
        result['extraTasks'].append(dict(name=name, minutes=minutes))
    return result


def new_plan(defaults):
    return dict(deadline=defaults['deadline'], gameLimit=defaults['game'],
                format=2, tasks=[], suppressed=[], phase='new', flag=None,
                startedAt=None, gameStartedAt=None, gameEndsAt=None, gameUsedMs=0)


def check_fixed_tasks(tasks, expected):
    fixed = {task['id']: task for task in tasks if task['id'] in FIXED_TASKS}
    validate(fixed.keys() == expected and
             all(task['name'] == FIXED_TASKS[task_id] and task['kind'] == 'routine'
                 for task_id, task in fixed.items()),
             '吃饭和洗漱的安排须与生成计划时的选择一致。')
    validate(BATH_ID not in fixed or tasks[-1]['id'] == BATH_ID, '洗漱需要排在最后。')


def pace_start(plan, day):
    # In-progress plans from older versions keep their established targets.
    return timestamp(day, plan['start']) if 'start' in plan else plan['startedAt']


def assign_targets(plan, day):
    cursor = pace_start(plan, day)
    for task in plan['tasks']:
        if task['finishedAt'] is not None and task.get('plannedFinishAt') is not None:
            cursor = task['plannedFinishAt']
        else:
            if task['kind'] != 'rest':
                cursor += task['minutes'] * MINUTE
            task['plannedFinishAt'] = cursor


def flag_target(plan, day):
    return timestamp(day, plan['deadline']) - plan['gameLimit'] * MINUTE


def flag_tier(delta):
    if delta >= 5 * MINUTE:
        return 'top'
    return 'low' if delta < -2 * MINUTE else 'middle'


def reach_flag(plan, day, now):
    goal = flag_target(plan, day)
    plan['flag'] = dict(tier=flag_tier(goal - now), at=now, targetAt=goal, choice=None)


def pending(plan):
    return [task for task in plan['tasks'] if task['finishedAt'] is None]


def elapsed(task, now):
    return task['elapsedMs'] + (max(0, now - task['startedAt']) if task['startedAt'] is not None else 0)


def start_next(plan, now):
    remaining = pending(plan)
    if remaining:
        remaining[0]['startedAt'] = now


def awaiting_reward(plan):
    flag = plan.get('flag') or {}
    return flag.get('tier') == 'top' and not flag.get('choice')


def can_start_game(plan, day, now):
    return plan['gameLimit'] * MINUTE > plan['gameUsedMs'] and now < timestamp(day, plan['deadline'])


def should_close_day(plan, day, now):
    undo = plan.get('undoCompletion')
    if undo and now < undo['expiresAt']:
        return False
    return (plan['phase'] == 'active' and not pending(plan) and not awaiting_reward(plan) and
            (plan['gameStartedAt'] is not None or
             (not plan.get('flag') and not can_start_game(plan, day, now))))


def finish_game(plan, now):
    end = min(now, plan['gameEndsAt'])
    plan['gameUsedMs'] += max(0, end - plan['gameStartedAt'])
    plan['gameStartedAt'] = None
    plan['gameEndsAt'] = None


class Store:
    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()
        if path.exists():
            self.data = json.loads(path.read_text(encoding='utf-8'))
        else:
            self.data = dict(revision=0, defaults=DEFAULTS.copy(), plans={})
        stored_defaults = self.data['defaults']
        if 'game' not in stored_defaults and stored_defaults == dict(start='16:30', deadline='21:30'):
            stored_defaults = {}
        self.data['defaults'] = {**DEFAULTS, **stored_defaults}
        self.data['defaults'].pop('start', None)

    def write(self, data):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temp = self.path.with_suffix('.tmp')
        with temp.open('w', encoding='utf-8') as handle:
            json.dump(data, handle, ensure_ascii=False, indent=2)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, self.path)
        self.data = data

    def commit(self, plan, day, defaults=None):
        self.write(dict(revision=self.data['revision'] + 1, defaults=defaults or self.data['defaults'],
                        plans={**self.data['plans'], day: plan}))

    def snapshot(self, day, now):
        plan = self.data['plans'].get(day) or new_plan(self.data['defaults'])
        if should_close_day(plan, day, now):
            plan = plan.copy()
            if plan['gameStartedAt'] is not None:
                finish_game(plan, now)
            plan['phase'] = 'done'
            self.commit(plan, day)
        return dict(day=day, now=now, revision=self.data['revision'], defaults=self.data['defaults'],
                    startAt=pace_start(plan, day), deadlineAt=timestamp(day, plan['deadline']),
                    rewardAmounts=REWARD_AMOUNTS, canChooseRoutines=True, plan=plan)

    def completion_history(self, now):
        today = datetime.fromtimestamp(now / 1000, TIME_ZONE).date()
        plans = self.data['plans']
        one_day = timedelta(days=1)

        def record(date):
            day = date.isoformat()
            plan = plans.get(day)
            if not plan or not plan['tasks']:
                return dict(day=day, status='unplanned')

            deadline = plan['deadline']
            cutoff = timestamp(day, deadline)
            times = [task.get('finishedAt') for task in plan['tasks']]
            finished_at = None if None in times else max(times)
            if finished_at is not None:
                status = 'complete' if finished_at <= cutoff else 'late'
            elif date == today and now <= cutoff:
                status = 'pending'
            else:
                status = 'incomplete'
            return dict(day=day, status=status, deadline=deadline, finishedAt=finished_at)

        days = [record(today - timedelta(days=offset)) for offset in range(364, -1, -1)]
        latest = days[-1]
        cutoff = timestamp(latest['day'], latest.get('deadline', self.data['defaults']['deadline']))
        streak = 0
        cursor = today
        if latest['status'] in {'pending', 'unplanned'} and now <= cutoff:
            cursor -= one_day
        while record(cursor)['status'] == 'complete':
            streak += 1
            cursor -= one_day
        return dict(days=days, streak=streak)

    def action(self, body, state):
        plan = copy.deepcopy(state['plan'])
        day, now = state['day'], state['now']
        action = body.get('action')
        phase = plan['phase']
        remaining = pending(plan)
        current = remaining[0] if remaining else None
        defaults = None
        is_course = plan.get('format') == 2
        if action == 'setup':
            validate(phase in {'new', 'draft'}, '今晚已经开始。')
            settings = deadline_settings(body)
            limit = body.get('gameLimit')
            validate(integer(limit, 0, 720), '游戏时间请输入 0 到 720 分钟。')
            routines = {DINNER_ID: body.get('includeDinner', True), BATH_ID: body.get('includeBath', True)}
            validate(all(type(included) is bool for included in routines.values()), '请选择是否安排吃饭和洗漱。')
            tasks = clean_tasks(body.get('tasks'))
            check_fixed_tasks(tasks, {task_id for task_id, included in routines.items() if included})
            previous = plan.get('previousDraft')
            if not previous and phase == 'draft':
                previous = {key: value for key, value in plan.items() if key != 'previousDraft'}
            plan = new_plan(self.data['defaults'])
            plan.update(**settings, phase='draft', tasks=tasks, gameLimit=limit)
            if previous:
                plan['previousDraft'] = previous
        elif action == 'save':
            validate(phase in {'draft', 'active'} and plan['gameStartedAt'] is None and not plan.get('flag'),
                     '今晚的任务已经完成。')
            settings = deadline_settings(body)
            limit = body.get('gameLimit')
            validate(integer(limit, 0, 720), '游戏上限请输入 0 到 720 分钟。')
            tasks = clean_tasks(body.get('tasks'))
            suppressed = body.get('suppressed')
            validate(isinstance(suppressed, list) and len(suppressed) <= 100 and
                     all(isinstance(item, str) and TASK_ID.fullmatch(item) for item in suppressed))
            completed = [task for task in plan['tasks'] if task['finishedAt'] is not None]
            validate(not {task['id'] for task in completed}.intersection(task['id'] for task in tasks))
            if current and phase == 'active':
                validate(tasks and tasks[0]['id'] == current['id'], '先做完当前任务，再调整它的位置。')
            previous = {task['id']: task for task in remaining}
            for task in tasks:
                old = previous.get(task['id'])
                if old:
                    task.update(startedAt=old['startedAt'], elapsedMs=old['elapsedMs'])
            tasks = completed + tasks
            if is_course:
                expected = {task['id'] for task in plan['tasks'] if task['id'] in FIXED_TASKS}
                check_fixed_tasks(tasks, expected)
            plan.update(**settings, tasks=tasks, gameLimit=limit, suppressed=suppressed)
            if is_course and phase == 'active':
                assign_targets(plan, day)
            if phase == 'active' and not current:
                plan.pop('undoCompletion', None)
                start_next(plan, now)
            if body.get('saveDefaults') is True:
                defaults = {**state['defaults'], **settings}
        elif action == 'defaults':
            defaults = daily_defaults(body, state['defaults'])
        elif action == 'start':
            validate(phase == 'draft' and (remaining or is_course), '请先添加今晚要做的事。')
            plan.pop('start', None)
            plan.update(phase='active', startedAt=now)
            if is_course:
                assign_targets(plan, day)
                if not remaining:
                    reach_flag(plan, day, now)
            start_next(plan, now)
        elif action == 'complete':
            validate(phase == 'active' and current and body.get('id') == current['id'], '当前任务已更新。')
            following = remaining[1] if len(remaining) > 1 else None
            plan['undoCompletion'] = dict(taskId=current['id'], token=state['revision'] + 1,
                                          expiresAt=now + UNDO_WINDOW, startedAt=current['startedAt'],
                                          elapsedMs=current['elapsedMs'],
                                          nextTaskId=following['id'] if following else None,
                                          nextStartedAt=following['startedAt'] if following else None,
                                          nextElapsedMs=following['elapsedMs'] if following else 0)
            current.update(elapsedMs=elapsed(current, now), finishedAt=now)
            if is_course and len(remaining) == 1:
                reach_flag(plan, day, now)
            start_next(plan, now)
        elif action == 'undoComplete':
            undo = plan.get('undoCompletion')
            validate(phase == 'active' and undo and now < undo['expiresAt'] and body.get('token') == undo['token'],
                     '这次完成已不能撤销。')
            task = next(task for task in plan['tasks'] if task['id'] == undo['taskId'])
            task.update(startedAt=undo['startedAt'], elapsedMs=undo['elapsedMs'], finishedAt=None)
            following = next((item for item in remaining if item['id'] == undo['nextTaskId']), None)
            if following:
                following.update(startedAt=undo['nextStartedAt'], elapsedMs=undo['nextElapsedMs'])
            if current and current is not following:
                current['startedAt'] = None
            plan['flag'] = None
            del plan['undoCompletion']
        elif action == 'rest':
            validate(phase == 'active' and plan['gameStartedAt'] is None and
                     (not current or current['kind'] not in {'eye', 'rest'}) and
                     (not is_course or (current and current['id'] != BATH_ID)), '现在不能插入休息。')
            rest = make_task(uuid4().hex, '先休息', 'rest', 5)
            rest['startedAt'] = now
            if current:
                current.update(elapsedMs=elapsed(current, now), startedAt=None)
                plan['tasks'].insert(plan['tasks'].index(current), rest)
            else:
                plan['tasks'].append(rest)
            if is_course:
                assign_targets(plan, day)
        elif action == 'reorder':
            validate(phase == 'active' and plan['gameStartedAt'] is None)
            ids = body.get('ids')
            by_id = {task['id']: task for task in remaining}
            validate(isinstance(ids, list) and len(ids) == len(by_id) and
                     all(isinstance(task_id, str) for task_id in ids) and set(ids) == set(by_id))
            validate(not current or ids[0] == current['id'], '当前任务保持在第一项。')
            validate(not is_course or BATH_ID not in by_id or ids[-1] == BATH_ID, '洗漱需要排在最后。')
            detached = body.get('detached')
            completed = [task for task in plan['tasks'] if task['finishedAt'] is not None]
            if isinstance(detached, str) and detached in by_id and by_id[detached]['autoFor']:
                anchor = by_id[detached]['autoFor']
                plan['suppressed'] = list(dict.fromkeys([*plan['suppressed'], anchor]))
                by_id[detached]['autoFor'] = None
            plan['tasks'] = completed + [by_id[task_id] for task_id in ids]
            if is_course:
                assign_targets(plan, day)
        elif action == 'reward':
            flag = plan.get('flag')
            choice = body.get('choice')
            validate(flag and flag['tier'] == 'top' and flag['choice'] is None and
                     choice in ('game', 'money'), '奖励已选定或今天没有可选奖励。')
            flag.update(choice=choice, amount=REWARD_AMOUNTS[choice], chosenAt=now)
        elif action == 'gameStart':
            validate(not awaiting_reward(plan), '先选一份奖励。')
            validate(phase == 'active' and not remaining and can_start_game(plan, day, now),
                     '现在没有可开始的游戏时间。')
            plan['phase'] = 'done'
        elif action == 'finish':
            validate(phase == 'active' and not remaining, '请先完成剩下的安排。')
            validate(not awaiting_reward(plan), '先选一份奖励。')
            plan['phase'] = 'done'
        else:
            raise InputError('未识别的操作。')
        if action in {'reward', 'gameStart', 'finish'}:
            plan.pop('undoCompletion', None)
        if should_close_day(plan, day, now):
            plan['phase'] = 'done'
        self.commit(plan, day, defaults)


def allowed_host(host):
    try:
        name = urlsplit(f'http://{host}').hostname
        if name == 'localhost' or (name and name.endswith('.local')):
            return True
        address = ipaddress.ip_address(name)
        return address.version == 4 and (address.is_private or address.is_loopback)
    except (TypeError, ValueError):
        return False


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        if len(args) > 1 and args[1] == '200' and args[0].startswith('GET /api/state '):
            return
        super().log_message(fmt, *args)

    def respond(self, status, content, mime):
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(content)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Security-Policy',
                         "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(content)

    def json(self, status, payload):
        self.respond(status, json.dumps(payload, ensure_ascii=False).encode(), 'application/json; charset=utf-8')

    def api(self, body=None):
        store = self.server.store
        with store.lock:
            day = datetime.now(TIME_ZONE).date().isoformat()
            now = time.time_ns() // 1_000_000
            state = store.snapshot(day, now)
            if body is not None:
                if (body.get('day'), body.get('revision')) != (day, state['revision']):
                    conflict = state
                else:
                    conflict = None
                    store.action(body, state)
                    state = store.snapshot(day, now)
            else:
                conflict = None
        if conflict:
            return self.json(409, {'error': '另一台设备或今天的记录有更新，已载入最新进度。', 'state': conflict})
        self.json(200, state)

    def do_GET(self):
        if not allowed_host(self.headers.get('Host', '')):
            return self.send_error(403)
        if self.path == '/api/state':
            self.api()
        elif self.path == '/api/history':
            store = self.server.store
            with store.lock:
                history = store.completion_history(time.time_ns() // 1_000_000)
            self.json(200, history)
        elif self.path in FILES:
            name, mime = FILES[self.path]
            content = (ROOT / 'web' / name).read_bytes()
            if name == 'index.html':
                version = escape((ROOT / 'VERSION').read_text(encoding='utf-8').strip())
                content = content.replace(b'{{VERSION}}', version.encode('utf-8'))
            self.respond(200, content, mime)
        else:
            self.send_error(404)

    def do_POST(self):
        host = self.headers.get('Host', '')
        if (not allowed_host(host) or self.headers.get('Origin') not in (None, f'http://{host}') or
                self.headers.get('X-Mario-Schedule') != '1'):
            return self.send_error(403)
        if self.path != '/api/state':
            return self.send_error(404)
        try:
            length = self.headers.get('Content-Length', '')
            validate(length.isascii() and length.isdecimal() and 0 < int(length) <= 65_536)
            body = json.loads(self.rfile.read(int(length)))
            validate(isinstance(body, dict))
            self.api(body)
        except (ValueError, UnicodeError) as error:
            message = str(error) if isinstance(error, InputError) else '无法读取这次请求。'
            self.json(400, {'error': message})
        except OSError:
            self.json(500, {'error': 'Mac 暂时无法保存，请稍后重试。'})


def main():
    parser = argparse.ArgumentParser(description='Mario Schedule 家庭日程')
    parser.add_argument('--bind', default='0.0.0.0')
    parser.add_argument('--port', type=int, default=8767)
    parser.add_argument('--data', type=Path, default=ROOT / 'data' / 'schedule.json')
    parser.add_argument('--open', action='store_true', help='启动时打开浏览器')
    args = parser.parse_args()
    with ThreadingHTTPServer((args.bind, args.port), Handler) as server:
        server.store = Store(args.data)
        port = server.server_port
        print(f'Mac 打开 http://127.0.0.1:{port}', flush=True)
        if args.bind == '0.0.0.0':
            try:
                with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
                    probe.connect(('192.168.0.1', 80))
                    address = probe.getsockname()[0]
                    print(f'iPad 同一家庭网络打开 http://{address}:{port}', flush=True)
            except OSError:
                pass
        if args.open:
            threading.Thread(target=webbrowser.open, args=(f'http://127.0.0.1:{port}',), daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == '__main__':
    main()
