#!/usr/bin/env bash
# Isolated fixture only. Never mount project data, Docker credentials, or a NAS.
set -euo pipefail
image=${DOCKER_IMAGE:?Use the locally built production image}
fixture=$(mktemp -d)
session="nuvyn-migration-smoke-${fixture##*.}-$$"
browser_sessions=()
browser_volumes=()
cleanup() {
  local status=$?
  trap - EXIT
  if docker inspect "$session" >/dev/null 2>&1; then
    docker stop "$session" >/dev/null 2>&1 || status=1
    docker rm "$session" >/dev/null 2>&1 || status=1
  fi
  if docker inspect "$session-restored" >/dev/null 2>&1; then
    docker stop "$session-restored" >/dev/null 2>&1 || status=1
    docker rm "$session-restored" >/dev/null 2>&1 || status=1
  fi
  for browser in "${browser_sessions[@]}"; do
    if docker inspect "$browser" >/dev/null 2>&1; then
      docker stop "$browser" >/dev/null 2>&1 || status=1
      docker rm "$browser" >/dev/null 2>&1 || status=1
    fi
  done
  if [ "${#browser_volumes[@]}" -gt 0 ]; then
    docker volume rm "${browser_volumes[@]}" >/dev/null 2>&1 || status=1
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
  docker volume rm "$session-data" "$session-work" "$session-target-vault" "$session-target-data" "$session-target-migration" >/dev/null 2>&1 || status=1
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
docker volume create "$session-target-vault" >/dev/null
docker volume create "$session-target-data" >/dev/null
docker volume create "$session-target-migration" >/dev/null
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
  local i target=${1:-$session}
  for ((i=0; i<80; i++)); do
    if docker exec "$target" node -e 'fetch("http://127.0.0.1:3000/api/health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' 2>/dev/null
    then return
    fi
    if [ "$(docker inspect -f '{{.State.Running}}' "$target")" = false ]; then break; fi
    sleep 1
  done
  docker logs "$target"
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
  const marker = JSON.parse(fs.readFileSync("/app/src/content/.nuvyn/storage-identity.json", "utf8"));
  if (marker.origin !== "new-instance" || db.prepare("SELECT value FROM settings WHERE key = ?").pluck().get("storage.pairing") !== JSON.stringify(marker)) throw Error("new source pairing differs");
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
docker exec -i -e NUVYN_TEST_PARTIAL_DB=/app/data/nuvyn.db "$session" node --input-type=module - < scripts/migration-online-http-smoke.mjs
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

# Production Compose and this target use the same root mounts and managed
# layout. The image creates the paired private children before database open.
cutover_mounts=(
  --read-only --user 1000:1000 --tmpfs /tmp:rw,size=32m --network none
  --security-opt no-new-privileges
  --mount "type=volume,src=$session-target-vault,dst=/app/src/content"
  --mount "type=volume,src=$session-target-data,dst=/app/data"
  --mount "type=volume,src=$session-target-migration,dst=/app/migration"
  --mount "type=volume,src=$session-work,dst=/home/node"
)
cutover_vault=/app/src/content/.nuvyn-instance/active
cutover_data=/app/data/.nuvyn-instance/active
target_env=(
  -e NUVYN_STORAGE_LAYOUT=managed -e NUVYN_MIGRATION_WORK_DIR=/app/migration/work
  -e NUVYN_PUBLIC_ORIGIN=http://127.0.0.1:3000
)
docker run -d --name "$session-restored" --hostname migration-isolated-target "${cutover_mounts[@]}" "${target_env[@]}" \
  -e NUVYN_SETUP_TOKEN=synthetic-migration-http-bootstrap-only "$image" >/dev/null
wait_for_health "$session-restored"
docker exec "$session-restored" node --input-type=module -e '
  import assert from "node:assert/strict";
  import { openAsBlob } from "node:fs";
  const base = "http://127.0.0.1:3000";
  const headers = { Origin: base, "Content-Type": "application/octet-stream",
    "X-Nuvyn-Setup-Token": "synthetic-migration-http-bootstrap-only",
    "X-Nuvyn-Package-Password": "synthetic-container-passphrase-only" };
  const send = async (route, file) => fetch(base + route, {
    method: "POST", body: await openAsBlob("/home/node/output/" + file), headers,
  });
  const missing = { domain:"note", code:"document-file-missing", resource:"inbox/migration-smoke-missing.md" };
  for (const [file, completeness] of [["online-fixture.nuvyn", "complete"], ["partial-fixture.nuvyn", "partial"]]) {
    const check = await send("/api/migration/setup-package", file);
    assert.equal(check.status, 200, await check.clone().text());
    assert.deepEqual(await check.json(), {result:"package-verified", completeness, pairing:"paired",
      ...(completeness === "partial" ? { integrity:{ issues:[missing] } } : {}) });
  }
  const route = "/api/migration/setup-restore";
  const review = await send(route, "partial-fixture.nuvyn");
  assert.equal(review.status, 200, await review.clone().text());
  const partial = await review.json();
  assert.equal(partial.result, "package-verified");
  assert.equal(partial.completeness, "partial");
  assert.equal(partial.pairing, "paired");
  assert.deepEqual(partial.integrity.issues.map(({domain, code, resource}) => ({domain, code, resource})),
    [missing]);
  const control = { Origin: base, "X-Nuvyn-Setup-Token": headers["X-Nuvyn-Setup-Token"], "X-Nuvyn-Restore-Id": partial.id };
  const denied = await fetch(base + route, { method:"PUT", headers:{...control, "Content-Type":"application/json"},
    body:JSON.stringify({confirmReplacement:true, externalWritersPaused:true}) });
  assert.equal(denied.status, 409);
  assert.equal((await denied.json()).code, "partial-package-not-restorable");
  assert.equal((await fetch(base + route, {method:"DELETE", headers:control})).status, 204);
  console.log("partial-package-verified-and-restore-refused");
  const status = await fetch(base + "/api/auth/status");
  assert.deepEqual(await status.json(), {authenticated:false,setupRequired:true});
'
# Use an initialized target with real existing rows for the overwrite step.
# Its standalone Setup credential is used only before replacement.
docker exec "$session-restored" node --input-type=module -e '
  import assert from "node:assert/strict";
  import { writeFileSync, readFileSync } from "node:fs";
  const root = "http://127.0.0.1:3000";
  const ids = readFileSync("/proc/self/mountinfo", "utf8").split("\n").map(line => line.split(" "));
  const mounted = ["/app/src/content", "/app/data", "/app/migration"].map(target => ids.find(line => line[4] === target)?.[0]);
  assert.ok(mounted.every(Boolean) && new Set(mounted).size === 3);
  for (const path of ["/app/src/content", "/app/data"]) {
    writeFileSync(path + "/.nuvyn-instance/active/old.txt", "original isolated target");
  }
  const setup = await fetch(root + "/api/auth/setup", {method:"POST",
     headers:{Origin:root,"Content-Type":"application/json"},
     body:JSON.stringify({bootstrapToken:"synthetic-migration-http-bootstrap-only",
       username:"old-target-owner",password:"synthetic-old-target-password-123"})});
  assert.equal(setup.status, 201, await setup.clone().text());
'
docker stop "$session-restored" >/dev/null
docker rm "$session-restored" >/dev/null
result=$(
  printf '%s\n' 'synthetic-container-passphrase-only' |
    docker run --rm -i "${cutover_mounts[@]}" "${target_env[@]}" \
      "$image" node --import tsx server/migration/cli.ts apply-restore \
        --input /home/node/output/online-fixture.nuvyn --staging /home/node/staging \
        --vault "$cutover_vault" --data "$cutover_data" \
        --stopped-isolated-target-confirmed --password-stdin
)
docker run --rm "${cutover_mounts[@]}" "$image" node --import tsx --input-type=module -e '
  import assert from "node:assert/strict";
  import fs from "node:fs";
  import path from "node:path";
  import D from "better-sqlite3";
  import { cutoverSlot } from "./server/migration/cutoverGate.ts";
  import { inspectStoragePairing } from "./server/migration/pairing.ts";
  import { attachmentVaultKey } from "./server/attachments/storageIdentity.ts";
  assert.equal(JSON.parse(process.argv[1]).result, "restored");
  const vault = "/app/src/content/.nuvyn-instance/active", data = "/app/data/.nuvyn-instance/active";
  for (const root of [vault, data]) {
    assert.equal(fs.readFileSync(path.join(cutoverSlot(root), "previous/old.txt"), "utf8"), "original isolated target");
    assert.ok(!fs.existsSync(path.join(cutoverSlot(root), "pending")));
    assert.ok(!fs.existsSync(path.join(root, "old.txt")));
  }
  assert.match(fs.readFileSync(path.join(vault, "inbox/migration-fixture.md"), "utf8"), /Docker migration fixture/);
  const db = new D(path.join(data,"nuvyn.db"), {readonly:true,fileMustExist:true});
  try {
    const row = db.prepare("SELECT * FROM note_image_identity").get();
    const file = fs.lstatSync(path.join(vault,row.path), {bigint:true});
    assert.deepEqual([row.vault_key,row.dev,row.ino,row.mtime], [attachmentVaultKey(vault),String(file.dev),String(file.ino),String(file.mtimeNs)]);
    assert.equal(db.prepare("SELECT COUNT(*) FROM auth_sessions WHERE revoked_at IS NULL").pluck().get(), 0);
    assert.equal(db.prepare("SELECT username FROM users").pluck().get(), "migration-fixture");
    assert.equal((await inspectStoragePairing(db, vault)).state, "paired");
  } finally { db.close(); }
' "$result"
docker run -d --name "$session-restored" --hostname migration-isolated-target "${cutover_mounts[@]}" "${target_env[@]}" "$image" >/dev/null
wait_for_health "$session-restored"

docker exec "$session-restored" node --input-type=module -e '
  import assert from "node:assert/strict";
  const origin = "http://127.0.0.1:3000";
  const status = await fetch(origin + "/api/auth/status");
  assert.deepEqual(await status.json(), {authenticated:false,setupRequired:false});
  const login = await fetch(origin + "/api/auth/login", {
    method:"POST", headers:{Origin:origin,"Content-Type":"application/json"},
    body:JSON.stringify({username:"migration-fixture",password:"synthetic-http-owner-password"}),
  });
  assert.equal(login.status, 200, await login.clone().text());
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const tree = await fetch(origin + "/api/tree", {headers:{Cookie:cookie}});
  assert.equal(tree.status, 200);
  assert.match(await tree.text(), /migration-fixture/);
'


# Both web entry points exercise the real packaged launcher without a remote
# network or access to Docker from the application container.
for scenario in managed-setup managed-owner legacy-setup legacy-owner; do
  mode=${scenario#*-}
  browser="$session-browser-$scenario"
  browser_sessions+=("$browser")
  browser_mounts=()
  for spec in 'vault:/app/src/content' 'data:/app/data' 'migration:/app/migration'; do
    volume="$browser-${spec%%:*}"
    docker volume create "$volume" >/dev/null
    browser_volumes+=("$volume")
    browser_mounts+=(--mount "type=volume,src=$volume,dst=${spec#*:}")
  done
  docker run -d --name "$browser" --hostname "migration-browser-$mode" \
    --read-only --user 1000:1000 --tmpfs /tmp:rw,size=32m --network none --security-opt no-new-privileges \
    "${browser_mounts[@]}" --mount "type=volume,src=$session-work,dst=/home/node,readonly" "${target_env[@]}" \
    -e "NUVYN_STORAGE_LAYOUT=${scenario%-*}" -e NUVYN_SETUP_TOKEN=synthetic-migration-http-bootstrap-only "$image" >/dev/null
  wait_for_health "$browser"
  if ! docker exec -i "$browser" node --input-type=module - "$mode" < scripts/migration-browser-restore-http-smoke.mjs; then
    docker logs "$browser"
    exit 1
  fi
done

# Use a different isolated mount set for each packaged layout. No
# environment token rotation or remount occurs during an in-place reset.
for mode in legacy managed; do
  browser="$session-reset-$mode"
  browser_sessions+=("$browser")
  browser_mounts=()
  for spec in 'vault:/app/src/content' 'data:/app/data' 'migration:/app/migration'; do
    volume="$browser-${spec%%:*}"
    docker volume create "$volume" >/dev/null
    browser_volumes+=("$volume")
    browser_mounts+=(--mount "type=volume,src=$volume,dst=${spec#*:}")
  done
  docker run -d --name "$browser" --hostname "$browser" \
    --read-only --user 1000:1000 --tmpfs /tmp:rw,size=32m --network none --security-opt no-new-privileges \
    --mount "type=bind,src=$PWD/scripts/maintenance-fixture.ts,dst=/app/scripts/maintenance-fixture.ts,readonly" \
    "${browser_mounts[@]}" "${target_env[@]}" -e "NUVYN_STORAGE_LAYOUT=$mode" \
    -e NUVYN_SETUP_TOKEN=synthetic-reset-original-token-for-ci-only "$image" >/dev/null
  wait_for_health "$browser"
  if ! docker exec -i -e NUVYN_TEST_RESET_VERIFY_DIR=/app/migration "$browser" node --import tsx --input-type=module - "$mode" < scripts/migration-browser-reset-http-smoke.mjs; then
    docker logs "$browser"
    exit 1
  fi
done
