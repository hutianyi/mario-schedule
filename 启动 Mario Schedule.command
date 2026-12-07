#!/bin/zsh
cd -- "${0:A:h}" || exit 1
url="http://127.0.0.1:8767/"
if /usr/bin/curl -fs --max-time 2 "$url" | /usr/bin/grep -Fq '<title>Mario Schedule · 今晚安排</title>'; then
  exec /usr/bin/open "$url"
fi
exec /usr/bin/python3 server.py --open
