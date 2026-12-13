#!/usr/bin/env bash
# Launch the built fork without putting a key in a file, command line or shell history.
set -eu
set +x
cd -- "$(dirname -- "$0")"
if [[ ! -f out/main/index.js || ! -x node_modules/.bin/electron ]]; then
  echo 'Build first with pnpm install and pnpm build.' >&2
  exit 1
fi
if [[ -z "${INFINITARY_OPENAI_LIVE_KEY:-}" ]]; then
  IFS= read -r -s -p 'OpenAI API key for GPT-Live (Enter to skip): ' INFINITARY_OPENAI_LIVE_KEY
  printf '\n'
fi
export INFINITARY_OPENAI_LIVE_KEY
# A separate profile avoids touching an installed copy's data.
profile="${XDG_CONFIG_HOME:-$HOME/.config}/Infinitary-Live"
unset INFINITARY_USER_DATA_DIR
unset OPENAI_API_KEY
if [[ -x node_modules/electron/dist/electron ]]; then
  exec node_modules/electron/dist/electron . --user-data-dir="$profile"
fi
exec node_modules/.bin/electron . --user-data-dir="$profile"
