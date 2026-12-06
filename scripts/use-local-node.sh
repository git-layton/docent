#!/usr/bin/env sh
# Ensure Node is available on PATH (falls back cleanly to Homebrew / nvm if needed)
if ! command -v node >/dev/null 2>&1; then
  for d in /opt/homebrew/bin /usr/local/bin "$HOME/.nvm/versions/node"/*/bin; do
    if [ -x "$d/node" ]; then
      export PATH="$d:$PATH"
      break
    fi
  done
fi
echo "Node: $(node --version)"
echo "npm:  $(npm --version)"
