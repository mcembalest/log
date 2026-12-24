#!/bin/sh
# Preserve the regular bash -c interface and process group. CPU-heavy children
# inherit lower priority while the HTTP server keeps its original priority.
exec /usr/bin/nice -n 5 /bin/bash "$@"
