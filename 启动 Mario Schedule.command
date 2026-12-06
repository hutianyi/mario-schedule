#!/bin/zsh
cd -- "${0:A:h}" || exit 1
if /usr/bin/curl -fsS --max-time 2 http://localhost:8765/api/state >/dev/null; then
  /usr/bin/open http://localhost:8765
  exit
fi
exec /usr/bin/python3 server.py --open
