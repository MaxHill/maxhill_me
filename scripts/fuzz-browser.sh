#!/bin/sh
# Run from apps/site or apps/golf. The app server belongs to `mise run run`.
set -eu

app=${1:?Expected site or golf}
shift
case "$app" in
  site) port=${SITE_PORT:-4321} ;;
  golf) port=${GOLF_PORT:-8080} ;;
  *) printf 'Unknown browser fuzz app: %s\n' "$app" >&2; exit 1 ;;
esac
url=${BOMBADIL_URL:-http://127.0.0.1:$port/}

# Help must work without a running app or a trace directory.
for argument in "$@"; do
  case "$argument" in
    -h|--help) exec pnpm exec bombadil browser test --help ;;
  esac
done

if ! curl --noproxy '*' --fail --silent --show-error \
  --connect-timeout 2 --max-time 10 --proto "=http,https" --output /dev/null -- "$url"; then
  printf '\nCannot reach %s. Start `mise run run` in apps/%s first.\n' "$url" "$app" >&2
  printf 'Use the same SITE_PORT or GOLF_PORT in both terminals for a custom port.\n' >&2
  exit 1
fi

# Bombadil's own CLI validates native options and supports explicit output paths.
# Do not overwrite a caller's output path or mix replay with a random time limit.
output_path_set=false
time_limit_set=false
replaying=false
for argument in "$@"; do
  case "$argument" in
    --output-path|--output-path=*) output_path_set=true ;;
    --time-limit|--time-limit=*) time_limit_set=true ;;
    --reproduce|--reproduce=*) replaying=true ;;
  esac
done
if [ "$output_path_set" = false ]; then
  mkdir -p .bombadil
  trace_directory=$(mktemp -d .bombadil/run-XXXXXXXX)
  set -- --output-path "$trace_directory/trace.bin" "$@"
  printf 'Bombadil trace: %s/%s/trace.bin\n' "$PWD" "$trace_directory"
fi
if [ "$time_limit_set" = false ] && [ "$replaying" = false ] && \
  [ -n "${BOMBADIL_TIME_LIMIT:-}" ]; then
  set -- --time-limit "$BOMBADIL_TIME_LIMIT" "$@"
fi

# Replace the shell: preserve native status (including 2 for violations) and signals.
exec pnpm exec bombadil browser test --headless "$url" ./bombadil.ts "$@"
