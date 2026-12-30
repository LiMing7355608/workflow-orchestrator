#!/bin/sh
cd -P "$(dirname "$0")" || exit 1
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"
if [ -d "$HOME/.nvm/versions/node" ]; then
  NVM_LATEST="$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | grep -E "^v[0-9]+\.[0-9]+\.[0-9]+$" | sort -V | tail -n 1)"
  if [ -n "$NVM_LATEST" ] && [ -d "$HOME/.nvm/versions/node/$NVM_LATEST/bin" ]; then
    export PATH="$HOME/.nvm/versions/node/$NVM_LATEST/bin:$PATH"
  fi
fi
for python in backend/.venv/bin/python .venv/bin/python python3; do
  if command -v "$python" >/dev/null 2>&1; then
    exec "$python" "workflow-launch/launch.py" "$@"
  fi
done
echo "Node.js 18+ or Python 3.9+ is required." >&2
exit 1
