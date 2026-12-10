#!/usr/bin/env bash
# Isolated fixture only. Never mount project data, Docker credentials, or a NAS.
set -euo pipefail
image=${DOCKER_IMAGE:?Use the locally built production image}
fixture=$(mktemp -d)
session="nuvyn-migration-smoke-${fixture##*.}-$$"
cleanup() {
  local status=$?
  trap - EXIT
  if docker inspect "$session" >/dev/null 2>&1; then
    docker stop "$session" >/dev/null 2>&1 || status=1
    docker rm "$session" >/dev/null 2>&1 || status=1
  fi
  if [ -d "$fixture/vault" ]; then
    # The service-owned directories belong to UID 1000, not the CI runner.
    # Clean the dedicated synthetic bind mount with the same non-root UID.
    docker run --rm --read-only --network none --user 1000:1000 \
      --mount "type=bind,src=$fixture/vault,dst=/app/src/content" "$image" node -e '
        const fs = require("node:fs");
        const path = require("node:path");
        const root = "/app/src/content";
        for (const entry of fs.readdirSync(root)) fs.rmSync(path.join(root, entry), {recursive:true,force:true});
      ' || status=1
  fi
  docker volume rm "$session-data" "$session-work" >/dev/null 2>&1 || status=1
  rm -rf -- "$fixture" || status=1
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
mkdir "$fixture/vault"
# The CI host UID may differ from the production image UID.
chmod 0777 "$fixture/vault"
docker volume create "$session-data" >/dev/null
docker volume create "$session-work" >/dev/null
common=(
  --read-only --user 1000:1000 --tmpfs /tmp:rw,size=32m --network none
  --security-opt no-new-privileges
  --mount "type=bind,src=$fixture/vault,dst=/app/src/content"
  --mount "type=volume,src=$session-data,dst=/app/data"
  --mount "type=volume,src=$session-work,dst=/home/node"
)
docker run --rm "${common[@]}" "$image" node -e '
  const fs = require("node:fs");
  fs.mkdirSync("/home/node/staging", {mode: 0o700});
  fs.mkdirSync("/home/node/output", {mode: 0o700});
  fs.mkdirSync("/home/node/online", {mode: 0o700});
  fs.writeFileSync("/home/node/source-key", Buffer.alloc(32, 11).toString("base64") + "\n", {mode: 0o600});
'
app_env=(-e NUVYN_PUBLIC_ORIGIN=http://127.0.0.1:3000 -e NUVYN_MASTER_KEY_FILE=/home/node/source-key
  -e NUVYN_SETUP_TOKEN=synthetic-migration-http-bootstrap-only -e NUVYN_MIGRATION_WORK_DIR=/home/node/online)
docker run -d --name "$session" "${common[@]}" "${app_env[@]}" "$image" >/dev/null
wait_for_health() {
  local i
  for ((i=0; i<80; i++)); do
    if docker exec "$session" node -e 'fetch("http://127.0.0.1:3000/api/health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' 2>/dev/null
    then return
    fi
    if [ "$(docker inspect -f '{{.State.Running}}' "$session")" = false ]; then break; fi
    sleep 1
  done
  docker logs "$session"
  return 1
}
wait_for_health
docker exec "$session" node --import tsx --input-type=module -e '
  import fs from "node:fs";
  import D from "better-sqlite3";
  import { encryptApiKey } from "./server/ai/keyEncryption.ts";
  import { registerNoteImage } from "./server/attachments/trash.ts";
  const image = "attachments/images/0ca956c4-6cb9-45de-9c2d-4cd9fca8dc4c.png";
  fs.mkdirSync("/app/src/content/attachments/images", {recursive:true});
  fs.writeFileSync("/app/src/content/" + image, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/h1sAAAAASUVORK5CYII=", "base64"));
  fs.writeFileSync("/app/src/content/inbox/migration-fixture.md", "# Docker migration fixture\n");
  const db = new D("/app/data/nuvyn.db");
  const key = Buffer.from(fs.readFileSync("/home/node/source-key","utf8").trim(), "base64");
  db.prepare("INSERT INTO ai_profiles(id,name,provider,encrypted_api_key,created_at,updated_at) VALUES(?, ?, ?, ?, ?, ?)")
    .run("fixture-profile","Fixture","openai",encryptApiKey("synthetic-ci-credential",key),1,1);
  key.fill(0);
  await registerNoteImage(db, "/app/src/content", image);
  db.close();
'
export_once() {
  printf '%s\n' 'synthetic-container-passphrase-only' |
    docker run --rm -i "${common[@]}" "$image" node --import tsx server/migration/cli.ts export \
      --vault /app/src/content --data /app/data --staging /home/node/staging --output /home/node/output/fixture.nuvyn \
      --offline-confirmed --source-key file --master-key-file /home/node/source-key --password-stdin
}
before="$(export_once 2>&1)" && { echo 'Migration unexpectedly ran against active storage'; exit 1; }
grep -Fx 'source-storage-not-exclusive' <<< "$before"
docker exec -i "$session" node --input-type=module - < scripts/migration-online-http-smoke.mjs
docker stop "$session" >/dev/null
export_once
docker start "$session" >/dev/null
wait_for_health
for package in fixture.nuvyn online-fixture.nuvyn; do
  printf '%s\n' 'synthetic-container-passphrase-only' |
    docker run --rm -i --read-only --user 1000:1000 --tmpfs /tmp:rw,size=32m --network none \
      --security-opt no-new-privileges --mount "type=volume,src=$session-work,dst=/home/node" \
      "$image" node --import tsx server/migration/cli.ts verify --input "/home/node/output/$package" \
        --staging /home/node/staging --password-stdin
done

# Stage both independently on a private third volume, without mounting
# the source roots. Reopen the result and check the actual fs generation.
for package in fixture.nuvyn online-fixture.nuvyn; do
  staged=$(
    printf '%s\n' 'synthetic-container-passphrase-only' |
      docker run --rm -i --read-only --user 1000:1000 --tmpfs /tmp:rw,size=32m --network none \
        --security-opt no-new-privileges --mount "type=volume,src=$session-work,dst=/home/node" \
        "$image" node --import tsx server/migration/cli.ts stage-restore --input "/home/node/output/$package" \
          --staging /home/node/staging --isolated-staging-confirmed --password-stdin
  )
  docker run --rm --read-only --user 1000:1000 --tmpfs /tmp:rw,size=32m --network none --security-opt no-new-privileges \
    --mount "type=volume,src=$session-work,dst=/home/node" "$image" node --import tsx --input-type=module -e '
      import assert from "node:assert/strict";
      import fs from "node:fs";
      import path from "node:path";
      import D from "better-sqlite3";
      import { attachmentVaultKey } from "./server/attachments/storageIdentity.ts";
      const report = JSON.parse(process.argv[1]);
      assert.equal(report.result, "restore-staged");
      assert.equal(report.activeImages, 1);
      const root = report.directory;
      assert.match(root, /^\/home\/node\/staging\/nuvyn-migration-[^/]+\/candidate$/);
      const vault = path.join(root, "vault");
      assert.match(fs.readFileSync(path.join(vault, "inbox/migration-fixture.md"), "utf8"), /Docker migration fixture/);
      const db = new D(path.join(root, "data/nuvyn.db"), {readonly:true,fileMustExist:true});
      const image = db.prepare("SELECT * FROM note_image_identity").get();
      const stat = fs.lstatSync(path.join(vault, image.path), {bigint:true});
      assert.equal(image.vault_key, attachmentVaultKey(vault));
      assert.equal(image.dev, String(stat.dev));
      assert.equal(image.ino, String(stat.ino));
      assert.equal(image.mtime, String(stat.mtimeNs));
      assert.equal(db.prepare("SELECT count(*) FROM auth_sessions WHERE revoked_at IS NULL").pluck().get(), 0);
      db.close();
      fs.rmSync(path.dirname(root), {recursive:true});
    ' "$staged"
done
