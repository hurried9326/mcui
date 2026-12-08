#!/bin/sh
set -eu

DATA_DIR="/data"

if [ "$(id -u)" -eq 0 ]; then
    mkdir -p "$DATA_DIR"
    if [ -n "$(find "$DATA_DIR" \( ! -user 10001 -o ! -group 10001 \) 2>/dev/null | head -n 1)" ]; then
        chown -Rh 10001:10001 "$DATA_DIR"
    fi
    exec su-exec 10001:10001 ./mcui-master "$@"
fi

exec ./mcui-master "$@"
