#!/bin/sh
set -eu

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
: "${PREFIX:?Ejecuta este script en Termux}"
mkdir -p "$HOME/.shortcuts" "$HOME/.local/share/csp"
chmod 700 "$HOME/.shortcuts"
staging=$(mktemp -d "$HOME/.local/share/csp/shortcuts.XXXXXX")
trap 'rm -f "$staging/CSP" "$staging/Actualizar CSP"; rmdir "$staging"' EXIT

printf '%s\n' "$project_dir" > "$HOME/.local/share/csp/project"
printf '#!%s/bin/sh\n' "$PREFIX" > "$staging/CSP"
cat >> "$staging/CSP" <<'EOF'
set -eu
base="$HOME/.local/share/csp"
cd "$(cat "$base/project")"
url=http://127.0.0.1:3001
pid=
if ! curl -fsS -o /dev/null "$url/api/network-info" 2>/dev/null; then
  CASTSCREEN_LAN=1 CASTSCREEN_TABLET=1 PORT=3001 nohup node server/index.js </dev/null >>"$base/server.log" 2>&1 &
  pid=$!
  printf '%s\n' "$pid" > "$base/server.pid"
  n=0
  until curl -fsS -o /dev/null "$url/api/network-info" 2>/dev/null; do
    n=$((n + 1))
    if [ "$n" -ge 40 ]; then
      printf 'CSP no arrancó. Revisa %s/server.log\n' "$base" >&2
      exit 1
    fi
    sleep 0.25
  done
fi
termux-open-url "$url"
if [ -n "$pid" ]; then
  wait "$pid"
fi
EOF

printf '#!%s/bin/sh\n' "$PREFIX" > "$staging/Actualizar CSP"
cat >> "$staging/Actualizar CSP" <<'EOF'
set -eu
base="$HOME/.local/share/csp"
cd "$(cat "$base/project")"
git pull --ff-only
npm ci
sh scripts/termux-shortcuts.sh
if [ -f "$base/server.pid" ]; then
  pid=$(cat "$base/server.pid")
  case "$pid" in
    ''|*[!0-9]*) ;;
    *)
      if [ "$(readlink "/proc/$pid/cwd" || :)" = "$PWD" ]; then
        command=$(tr '\000' ' ' < "/proc/$pid/cmdline" 2>/dev/null || :)
        case "$command" in
          'node server/index.js '|"node $PREFIX/bin/node server/index.js "|"$PREFIX/bin/node server/index.js ")
            kill "$pid"
            ;;
        esac
      fi
      ;;
  esac
fi
printf 'Actualización lista. Pulsa Intro para cerrar.\n'
read -r _
EOF

chmod 700 "$staging/CSP" "$staging/Actualizar CSP"
mv -f "$staging/CSP" "$staging/Actualizar CSP" "$HOME/.shortcuts/"
