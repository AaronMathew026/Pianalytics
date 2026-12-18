#!/usr/bin/env bash
# Start Pianalytics: one process serves the API, the WebSocket play loop and the web UI.
#   ./run.sh            start on http://127.0.0.1:8000
#   ./run.sh --demo     first import the generated 5-minute test piece with two simulated takes
# Environment: PIANALYTICS_PORT (8000), PIANALYTICS_HOST (127.0.0.1), PIANALYTICS_DATA (./data),
#              PIANALYTICS_CLAUDE=0 to never run Claude Code, PIANALYTICS_CLAUDE_MODEL to pick its model.
set -euo pipefail
cd "$(dirname "$0")"

if [ -x .venv/bin/python ]; then PY=.venv/bin/python
elif [ -x .venv/Scripts/python.exe ]; then PY=.venv/Scripts/python.exe   # Git Bash on Windows
else
  echo "Creating .venv (first run)..."
  if command -v uv >/dev/null 2>&1; then
    uv venv --python 3.11 .venv
    PY=.venv/bin/python; [ -x "$PY" ] || PY=.venv/Scripts/python.exe
    uv pip install --python "$PY" -e ".[midi]" || uv pip install --python "$PY" -e .
  else
    BASE=${PYTHON:-python3.11}
    command -v "$BASE" >/dev/null 2>&1 || BASE=python3
    "$BASE" -m venv .venv
    PY=.venv/bin/python
    "$PY" -m pip install -q --upgrade pip
    # python-rtmidi (USB MIDI) is optional: the app runs without it, using the virtual keyboard and simulator
    "$PY" -m pip install -q -e ".[midi]" || { echo "python-rtmidi failed to install; continuing without USB MIDI"; "$PY" -m pip install -q -e .; }
  fi
fi

if [ "${1:-}" = "--demo" ]; then
  "$PY" scripts/make_demo.py ${PIANALYTICS_DATA:+--data "$PIANALYTICS_DATA"}
fi

HOST=${PIANALYTICS_HOST:-127.0.0.1}
PORT=${PIANALYTICS_PORT:-8000}
echo "Pianalytics: open http://$HOST:$PORT  (Ctrl+C to stop)"
exec "$PY" -m uvicorn --factory pianalytics.server:create_app --host "$HOST" --port "$PORT" --log-level warning
