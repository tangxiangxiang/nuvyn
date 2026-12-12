#!/bin/sh
set -eu

# Preserve a direct tini -> prod.ts chain for legacy and all caller commands.
# Only the packaged, managed service needs the supervised restore child.
if [ "${NUVYN_STORAGE_LAYOUT:-legacy}" = managed ] && [ "$#" -eq 4 ] \
   && [ "$1" = node ] && [ "$2" = --import ] && [ "$3" = tsx ] && [ "$4" = server/prod.ts ]; then
  set -- node --import tsx server/launch.ts
fi

exec /usr/bin/tini -- "$@"
