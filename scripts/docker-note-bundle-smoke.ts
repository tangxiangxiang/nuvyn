import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { buildFolderBundle, buildMarkdownBundle } from '../src/lib/markdownBundle'
import { readNoteBundle, readPortableBundle } from '../server/noteBundleManifest'

const exec = promisify(execFile)
const image = process.env.DOCKER_IMAGE ?? 'nuvyn-ci-smoke'
const origin = 'http://127.0.0.1:3000' // Synthetic Browser Origin, independent of the auto-assigned host port.
const bootstrapToken = 'nuvyn-test-deployment-bundle-bootstrap-only'
const credentials = { username: 'bundle-smoke', password: 'nuvyn-test-deployment-bundle-owner-only' }
const name = 'nuvyn-bundle-smoke-' + process.pid + '-' + Date.now()
const vaultPath = '/app/src/content'
const dataPath = '/app/data'
const root = await mkdtemp(path.join(os.tmpdir(), 'nuvyn-bundle-smoke-'))
const vault = path.join(root, 'vault')
const data = path.join(root, 'data')
const archive = path.join(root, 'fixture.zip')
const files = new Map<string, string | Uint8Array>([
  ['inbox/deep/chapter.md', '<!--@include: ../summary.md{1-2}-->\n\n<<< ./example.ts#sample\n'],
  ['inbox/summary.md', '# Included lines\n\n![Outside selection](./not-bundled.png)\n'],
  ['inbox/deep/example.ts', '\ufeff// #region sample\r\nconst value = 17\r\n// #endregion sample\r\n'],
  ['attachments/sample.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAQMAAACnuvRZAAAABlBMVEX/AAAAAP9sof2OAAAADElEQVQI12NgYHgAAADkAOF67cd7AAAAAElFTkSuQmCC', 'base64')],
])
const containers = new Set<string>()
const signal = new AbortController().signal
let baseUrl = ''
let cookie = ''
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

async function docker(...args: string[]) {
  return (await exec('docker', args, { timeout: 20_000, maxBuffer: 1024 * 1024 })).stdout.trim()
}
async function poll(label: string, fn: () => Promise<boolean>, timeout: number) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await fn()) return
    await delay(150)
  }
  throw Error(label + ' timed out')
}
async function launch(container: string, crash = false) {
  containers.add(container)
  const uid = process.getuid?.()
  const gid = process.getgid?.()
  assert(uid !== undefined && gid !== undefined, 'CI Docker smoke requires POSIX file ownership')
  await docker(
    'run', '-d', '--name', container, '--read-only', '--tmpfs', '/tmp:rw,mode=1777',
    '--user', uid + ':' + gid, '-e', 'NODE_ENV=production', '-e', 'HOST=0.0.0.0', '-e', 'PORT=3000',
    '-e', 'NUVYN_PUBLIC_ORIGIN=' + origin, '-e', 'NUVYN_SETUP_TOKEN=' + bootstrapToken,
    '--mount', 'type=bind,src=' + vault + ',dst=' + vaultPath,
    '--mount', 'type=bind,src=' + data + ',dst=' + dataPath,
    ...crash ? [
      '--mount', 'type=bind,src=' + archive + ',dst=/fixture.zip,readonly',
      '-e', 'NUVYN_IMPORT_VAULT=' + vaultPath, '-e', 'NUVYN_IMPORT_DB=' + dataPath + '/nuvyn.db',
      '-e', 'NUVYN_IMPORT_ZIP=/fixture.zip', '-e', 'NUVYN_IMPORT_CRASH_POINT=bundle-before-metadata',
      '--entrypoint', '/usr/local/bin/node', image,
      '--import', 'tsx', 'server/__tests__/fixtures/note-bundle-crash-child.ts',
    ] : ['-p', '127.0.0.1::3000', image],
  )
  if (crash) return
  const host = await docker('port', container, '3000/tcp')
  assert.match(host, /^127\.0\.0\.1:\d+$/u)
  baseUrl = 'http://' + host
  await poll('production health', async () => {
    const state = await docker('inspect', '--format', '{{.State.Status}}', container)
    assert.equal(state, 'running', 'production container exited before health')
    return fetch(baseUrl + '/api/health', { signal: AbortSignal.timeout(1000) }).then(response => response.ok, () => false)
  }, 30_000)
}
async function api(pathname: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  headers.set('Origin', origin)
  if (cookie) headers.set('Cookie', cookie)
  return fetch(baseUrl + pathname, { ...init, headers, redirect: 'error', signal: AbortSignal.timeout(20_000) })
}
async function authenticate(setup: boolean) {
  cookie = ''
  const response = await api(setup ? '/api/auth/setup' : '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(setup ? { ...credentials, bootstrapToken } : credentials),
  })
  assert.equal(response.status, setup ? 201 : 200, 'production authentication status')
  cookie = response.headers.getSetCookie()[0]?.split(';')[0] ?? ''
  assert(cookie.startsWith('nuvyn_session='), 'expected loopback session cookie')
}
async function upload(route: string, filename: string, bytes: Uint8Array, token?: string, folder = 'inbox') {
  const form = new FormData()
  form.set('manifest', JSON.stringify({ folder, strategy: 'keep-both', names: [filename], token }))
  form.set('file', new File([Uint8Array.from(bytes)], filename))
  const response = await api('/api/note-import/' + route, { method: 'POST', body: form })
  assert.equal(response.status, 200, route + ' ' + await response.clone().text())
  return response.json()
}

async function validateExport(zip: Uint8Array<ArrayBuffer>) {
  const result = await api('/api/note-bundle-export/validate', {
    method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: zip,
  })
  assert.equal(result.status, 204, await result.text())
}

try {
  await mkdir(vault)
  await mkdir(data)
  const raw = '# Packaged bundle\n\n<!--@include: ./deep/chapter.md-->\n\n![Sample](@/attachments/sample.png)\n'
  const source = await buildMarkdownBundle({ path: 'inbox/docker-bundle', title: 'Packaged bundle', filename: 'docker-bundle.md', raw }, {
    notePaths: [], read: async ({ path }) => ({ content: files.get(path)!, verify: async () => true }),
    board: async () => { throw Error('Unexpected Board') },
  }, signal)
  await writeFile(archive, source.zip)
  const first = name + '-first'
  await launch(first)
  await authenticate(true)
  await validateExport(source.zip)
  const markdown = Buffer.from('# Packaged Markdown import')
  const ordinary = await upload('preview', 'plain.md', markdown)
  await upload('apply', 'plain.md', markdown, ordinary.token)
  assert.equal((await (await api('/api/posts/inbox/plain')).json()).raw, markdown.toString('utf8'))
  await docker('stop', '--timeout', '10', first)

  const crash = name + '-crash'
  await launch(crash, true)
  await poll('packaged crash fixture checkpoint', async () => {
    const { stdout } = await exec('docker', ['logs', crash], { timeout: 3000 })
    return stdout.includes('READY:bundle-before-metadata')
  }, 12_000)
  const relative = 'inbox/docker-bundle/docker-bundle'
  assert.match(await readFile(path.join(vault, relative + '.md'), 'utf8'), /Packaged bundle/u)
  await docker('kill', '--signal', 'KILL', crash)

  await launch(name + '-recovered')
  await authenticate(false)
  assert.equal((await api('/api/posts/' + relative)).status, 404)
  assert.equal((await api('/api/posts/inbox/plain')).status, 200)
  await assert.rejects(readFile(path.join(vault, relative + '.md')), { code: 'ENOENT' })
  const plan = await upload('bundle-preview', 'fixture.zip', source.zip)
  assert.equal(plan.entryPath, relative + '.md')
  assert.equal(plan.conflict, false)
  const applied = await upload('bundle-apply', 'fixture.zip', source.zip, plan.token)
  assert.equal(applied.resourceCount, 2)
  assert.equal(applied.paths.length, 3)
  const saved = await (await api('/api/posts/' + relative)).json()
  assert(saved.metadata.id)
  const reexport = await buildMarkdownBundle({ path: relative, title: 'Packaged bundle', filename: 'docker-bundle.md', raw: saved.raw }, {
    notePaths: applied.paths, read: async ({ kind, path }) => {
      const url = '/api/markdown-resources?' + new URLSearchParams({ kind, path, bundle: '1' })
      const response = await api(url)
      assert.equal(response.status, 200)
      const content = kind === 'image' ? new Uint8Array(await response.arrayBuffer()) : (await response.json()).content
      const digest = response.headers.get('x-nuvyn-resource-sha256')
      assert(digest)
      return { content, verify: async () => (await api(url + '&verify=' + digest)).status === 204 }
    }, board: async () => { throw Error('Unexpected Board') }, verifyArchive: validateExport,
  }, signal)
  const reopened = await readNoteBundle(reexport.zip, signal)
  const objects = [...reopened.resources.values()]
  assert.equal(sha(objects.find(resource => resource.kinds.has('image'))!.bytes), sha(files.get('attachments/sample.png') as Uint8Array))
  assert.equal(Buffer.from(objects.find(resource => resource.kinds.has('snippet'))!.bytes).toString('utf8'), files.get('inbox/deep/example.ts'))
  console.log('Production Docker: Markdown and nested Bundle import, SIGKILL recovery, and re-export passed.')

  const project = 'project-smoke'
  const sourceFolder = 'literature/' + project
  const importedFolder = 'inbox/' + project
  await mkdir(path.join(vault, sourceFolder, 'empty/nested'), { recursive: true })
  await mkdir(path.join(vault, sourceFolder, 'assets'), { recursive: true })
  await mkdir(path.join(vault, 'literature/project-shared'), { recursive: true })
  await writeFile(path.join(vault, 'literature/project-shared/common.md'),
    '## Covered\n\n![Needed](./needed.png)\n\n![Outside effective range](./outside.png)\n')
  await writeFile(path.join(vault, 'literature/project-shared/needed.png'), files.get('attachments/sample.png')!)
  await writeFile(path.join(vault, 'literature/project-shared/outside.png'), files.get('attachments/sample.png')!)
  await writeFile(path.join(vault, sourceFolder, 'start.md'),
    '# Folder project\n\n[[./guide#second|Guide]]\n\n<!--@include: ../project-shared/common.md{1-3}-->\n')
  await writeFile(path.join(vault, sourceFolder, 'guide.md'), '## Second\n\nUnlinked from any external Note.\n')
  await writeFile(path.join(vault, sourceFolder, 'assets/unreferenced.png'), files.get('attachments/sample.png')!)
  await writeFile(path.join(vault, sourceFolder, 'assets/Example.java'), 'class Example {}\n')
  const exportProject = async (folder: string) => {
    const url = '/api/note-folder-export/inventory?' + new URLSearchParams({ folder })
    const response = await api(url)
    assert.equal(response.status, 200, await response.clone().text())
    const { inventory, revision } = await response.json()
    return buildFolderBundle(inventory, {
      notePaths: inventory.notePaths,
      async read({ kind, path }) {
        const url = '/api/markdown-resources?' + new URLSearchParams({ kind, path, bundle: '1' })
        const response = await api(url)
        assert.equal(response.status, 200, await response.clone().text())
        const content = kind === 'image' ? new Uint8Array(await response.arrayBuffer()) : (await response.json()).content
        const digest = response.headers.get('x-nuvyn-resource-sha256')
        assert(digest)
        return { content, verify: async () => (await api(url + '&verify=' + digest)).status === 204 }
      },
      board: async () => { throw Error('Unexpected Board') },
      verifyRoot: async () => (await api(url + '&verify=' + revision)).status === 204,
      verifyArchive: validateExport,
    }, signal)
  }
  const folderBundle = await exportProject(sourceFolder)
  assert.equal(folderBundle.manifest.documents.length, 2)
  assert(!folderBundle.manifest.resources.some(item => item.bundlePath.endsWith('/outside.png')))
  assert(folderBundle.manifest.directories.includes('vault/' + sourceFolder + '/empty/nested'))
  await writeFile(archive, folderBundle.zip)
  await docker('stop', '--timeout', '10', name + '-recovered')
  const crashFolder = name + '-crash-folder'
  await launch(crashFolder, true)
  await poll('packaged Folder Bundle crash checkpoint', async () => {
    const { stdout } = await exec('docker', ['logs', crashFolder], { timeout: 3000 })
    return stdout.includes('READY:bundle-before-metadata')
  }, 12_000)
  assert.deepEqual(await readdir(path.join(vault, importedFolder, 'empty/nested')), [])
  assert.equal(sha(await readFile(path.join(vault, importedFolder, 'assets/unreferenced.png'))), sha(files.get('attachments/sample.png') as Uint8Array))
  await docker('kill', '--signal', 'KILL', crashFolder)
  await launch(name + '-recovered-folder')
  await authenticate(false)
  await assert.rejects(readdir(path.join(vault, importedFolder)), { code: 'ENOENT' })
  const folderPlan = await upload('bundle-preview', 'project.zip', folderBundle.zip)
  assert.equal(folderPlan.projectFolder, importedFolder)
  assert.equal(folderPlan.documentCount, 2)
  const restored = await upload('bundle-apply', 'project.zip', folderBundle.zip, folderPlan.token)
  assert.equal(restored.projectFolder, importedFolder)
  const reexportedProject = await exportProject(importedFolder)
  const again = await readPortableBundle(reexportedProject.zip, signal)
  assert.equal(again.roots.length, 2)
  assert(![...again.resources.keys()].some(item => item.endsWith('/outside.png')))
  assert.match([...again.resources.values()].find(item => item.path.endsWith('/common.md'))!.raw!, /Outside effective range/u)
  const second = await upload('bundle-preview', 'project.zip', reexportedProject.zip, undefined, 'archive')
  const third = await upload('bundle-apply', 'project.zip', reexportedProject.zip, second.token, 'archive')
  assert.equal(third.projectFolder, 'archive/' + project)
  assert.deepEqual(await readdir(path.join(vault, third.projectFolder, 'empty/nested')), [])
  assert(again.project?.directories.includes('vault/' + importedFolder + '/empty/nested'))
  assert.equal(sha(again.resources.get('vault/' + importedFolder + '/assets/unreferenced.png')!.bytes), sha(files.get('attachments/sample.png') as Uint8Array))
  const emptyFolder = 'literature/empty-project-smoke'
  await mkdir(path.join(vault, emptyFolder, 'empty-child'), { recursive: true })
  const empty = await exportProject(emptyFolder)
  assert.equal(empty.manifest.documents.length, 0)
  const emptyPlan = await upload('bundle-preview', 'empty-project.zip', empty.zip)
  const restoredEmpty = await upload('bundle-apply', 'empty-project.zip', empty.zip, emptyPlan.token)
  assert.deepEqual(restoredEmpty.paths, [])
  assert.deepEqual(await readdir(path.join(vault, restoredEmpty.projectFolder, 'empty-child')), [])
  console.log('Production Docker: unified export validation, Folder Bundle external Include round trip, empty project and SIGKILL recovery passed.')
} finally {
  for (const container of containers) await docker('rm', '-f', container).catch(() => {})
  await rm(root, { recursive: true, force: true })
}
