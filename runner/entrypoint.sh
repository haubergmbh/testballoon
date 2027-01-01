#!/bin/sh
# Hand RUNNER_TOKEN to the runner on stdin and drop it from the environment, so neither the runner's
# /proc/<pid>/environ nor any module child process ever carries it. No pipeline: the shell
# itself must exec (into tini, which starts node), or it would stay PID 1 with the token in its environment.
# --disable-sigusr1: no signal from another process may open the debugger of the runner.
set -eu
if [ "${RUNNER_MODE:-}" = "once" ]; then
  # Cluster: one job on stdin from the engine, no RUNNER_TOKEN.
  exec /usr/bin/tini -- node --disable-sigusr1 /runner/src/main.mjs
fi
if [ -z "${RUNNER_TOKEN:-}" ]; then
  echo "RUNNER_TOKEN is not set" >&2
  exit 1
fi
exec env -u RUNNER_TOKEN /usr/bin/tini -- node --disable-sigusr1 /runner/src/main.mjs <<EOF_TOKEN
$RUNNER_TOKEN
EOF_TOKEN
