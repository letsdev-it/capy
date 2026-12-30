#!/bin/sh
set -eu
bin=$(CDPATH= cd -P "$(dirname "$0")" && pwd)
exec node "$bin/capy-runner.js" "$@"
