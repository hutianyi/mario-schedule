#!/bin/zsh
cd -- "${0:A:h}" || exit 1
url="http://127.0.0.1:8767/"

mario_is_running() {
  /usr/bin/curl -fs --max-time 1 "$url" | /usr/bin/grep -Fq '<title>Mario Schedule · 今晚安排</title>'
}

mario_open_page() {
  /usr/bin/open "$url" || print -r -- "请在浏览器打开 $url"
}

if mario_is_running; then
  mario_open_page
  exit 0
fi

/bin/mkdir -p data || exit 1
log_file="$PWD/data/server.log"
server_pid=$(/usr/bin/python3 - "$log_file" <<'PY'
import subprocess
import sys

with open(sys.argv[1], 'ab') as log:
    server = subprocess.Popen(
        [sys.executable, 'server.py'],
        stdin=subprocess.DEVNULL,
        stdout=log,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
print(server.pid)
PY
) || exit 1

for attempt in {1..30}; do
  if mario_is_running; then
    print -r -- 'Mario Schedule 已在后台运行，可以关闭终端。'
    mario_open_page
    exit 0
  fi
  kill -0 "$server_pid" 2>/dev/null || break
  /bin/sleep 0.1
done

print -u2 -r -- "Mario Schedule 启动失败，请查看 $log_file"
exit 1
