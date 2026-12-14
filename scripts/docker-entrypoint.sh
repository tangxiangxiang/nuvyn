#!/bin/sh
set -eu

# Supervise the packaged server so Legacy and Managed both restart after
# an authorized maintenance operation. Leave caller-supplied commands alone.
if [ "$#" -eq 4 ] \
   && [ "$1" = node ] && [ "$2" = --import ] && [ "$3" = tsx ] && [ "$4" = server/prod.ts ]; then
  set -- node --import tsx server/launch.ts
fi

exec /usr/bin/tini -- "$@"
