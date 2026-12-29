import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyReleaseCi } from '../release-ci-gate.mjs'

const repo = 'tangxiangxiang/nuvyn'
const sha = 'a'.repeat(40)
const workflows = [
  ['ci.yml', ['static-check', 'unit', 'integration-history', 'integration-recovery', 'tags-scale']],
  ['ci-browser.yml', [
    'e2e-application (shard 1/6)', 'e2e-application (shard 2/6)', 'e2e-application (shard 3/6)',
    'e2e-application (shard 4/6)', 'e2e-application (shard 5/6)', 'e2e-application (shard 6/6)',
    'draft-store-e2e', 'auth-browser',
  ]],
  ['ci-platform.yml', [
    'platform-compatibility (ubuntu-latest, Node 22)',
    'platform-compatibility (windows-latest, Node 24)',
    'platform-compatibility (macos-26-intel, Node 24)', 'docker-smoke',
  ]],
  ['ci-visual.yml', ['visual']],
]

function fixture() {
  const data = new Map()
  for (const [index, [workflow, names]] of workflows.entries()) {
    const id = index + 100
    const run = {
      id, run_number: 10, run_attempt: 2,
      head_sha: sha, head_branch: 'main', event: 'push',
      head_repository: { full_name: repo },
      path: `.github/workflows/${workflow}@main`, status: 'completed', conclusion: 'success',
    }
    const jobs = names.map((name, i) => ({
      name, run_id: id, head_sha: sha, status: 'completed', conclusion: 'success',
      // GitHub preserves successful jobs from the prior attempt.
      run_attempt: i === 0 ? 2 : 1,
    }))
    data.set(`/repos/${repo}/actions/workflows/${workflow}/runs`, { total_count: 1, workflow_runs: [run] })
    data.set(`/repos/${repo}/actions/runs/${id}/jobs`, { total_count: jobs.length, jobs })
    data.set(`/repos/${repo}/actions/runs/${id}`, { ...run })
  }
  return {
    data,
    read(path, query) {
      assert.ok(data.has(path), path)
      if (path.endsWith('/runs')) assert.deepEqual(query, { branch: 'main', event: 'push', head_sha: sha, per_page: '100' })
      if (path.endsWith('/jobs')) assert.deepEqual(query, { filter: 'latest', per_page: '100' })
      return data.get(path)
    },
    runs(workflow) { return data.get(`/repos/${repo}/actions/workflows/${workflow}/runs`) },
    jobs(id) { return data.get(`/repos/${repo}/actions/runs/${id}/jobs`) },
  }
}

test('all 18 required jobs pass, including jobs retained after retry', () => {
  const f = fixture()
  assert.equal(verifyReleaseCi(repo, sha, f.read).reduce((n, run) => n + run.jobs, 0), 18)
})

test('missing Visual run cannot be replaced by successful core CI', () => {
  const f = fixture()
  Object.assign(f.runs('ci-visual.yml'), { total_count: 0, workflow_runs: [] })
  assert.throws(() => verifyReleaseCi(repo, sha, f.read), /missing or incomplete/)
})

for (const conclusion of ['failure', 'cancelled', 'skipped', null]) {
  test(`latest run with ${conclusion} blocks an earlier success`, () => {
    const f = fixture()
    const runs = f.runs('ci-visual.yml')
    runs.workflow_runs.push({ ...runs.workflow_runs[0], id: 999, run_number: 11,
      status: conclusion === null ? 'queued' : 'completed', conclusion })
    runs.total_count = 2
    assert.throws(() => verifyReleaseCi(repo, sha, f.read), /not successful/)
  })
}

for (const fields of [{ head_sha: 'b'.repeat(40) }, { event: 'pull_request' }, { head_branch: 'feature/pets' }, { path: '.github/workflows/other.yml@main' }, { head_repository: { full_name: 'other/nuvyn' } }]) {
  test(`rejects incorrect run identity: ${Object.keys(fields)[0]}`, () => {
    const f = fixture()
    Object.assign(f.runs('ci.yml').workflow_runs[0], fields)
    assert.throws(() => verifyReleaseCi(repo, sha, f.read), /unexpected workflow run identity/)
  })
}

test('blocks a missing or duplicated shard', () => {
  const f = fixture()
  const { jobs } = f.jobs(101)
  jobs[5].name = jobs[4].name
  assert.throws(() => verifyReleaseCi(repo, sha, f.read), /required job/)
  jobs.pop()
  assert.throws(() => verifyReleaseCi(repo, sha, f.read), /missing or unexpected jobs/)
})

test('blocks skipped required job despite successful workflow conclusion', () => {
  const f = fixture()
  f.jobs(103).jobs[0].conclusion = 'skipped'
  assert.throws(() => verifyReleaseCi(repo, sha, f.read), /required job/)
})

test('blocks a rerun started during verification', () => {
  const f = fixture()
  f.data.get(`/repos/${repo}/actions/runs/103`).run_attempt = 3
  assert.throws(() => verifyReleaseCi(repo, sha, f.read), /run changed/)
})

test('API failures fail closed', () => {
  assert.throws(() => verifyReleaseCi(repo, sha, () => { throw new Error('API unavailable') }), /API unavailable/)
})

for (const fields of [{ head_sha: 'b'.repeat(40) }, { run_id: 999 }]) {
  test(`rejects required job with incorrect ${Object.keys(fields)[0]}`, () => {
    const f = fixture()
    Object.assign(f.jobs(103).jobs[0], fields)
    assert.throws(() => verifyReleaseCi(repo, sha, f.read), /required job/)
  })
}

test('incomplete workflow list and unreadable job evidence block release', () => {
  const f = fixture()
  f.runs('ci.yml').total_count = 2
  assert.throws(() => verifyReleaseCi(repo, sha, f.read), /missing or incomplete/)
})
