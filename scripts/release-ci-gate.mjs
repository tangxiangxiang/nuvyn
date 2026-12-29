import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// This is the release contract, not a second test implementation.
// Keep the required names in sync with the four push workflows.
const requiredWorkflows = {
  'ci.yml': ['static-check', 'unit', 'integration-history', 'integration-recovery', 'tags-scale'],
  'ci-browser.yml': [
    ...Array.from({ length: 6 }, (_, i) => `e2e-application (shard ${i + 1}/6)`),
    'draft-store-e2e', 'auth-browser',
  ],
  'ci-platform.yml': [
    'platform-compatibility (ubuntu-latest, Node 22)',
    'platform-compatibility (windows-latest, Node 24)',
    'platform-compatibility (macos-26-intel, Node 24)',
    'docker-smoke',
  ],
  'ci-visual.yml': ['visual'],
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function exactPush(run, repository, sha, workflow) {
  const path = run.path?.split('@')[0]
  return run.head_sha === sha && run.head_branch === 'main' && run.event === 'push'
    && run.head_repository?.full_name === repository && path === `.github/workflows/${workflow}`
}

export function verifyReleaseCi(repository, sha, getJson) {
  assert(/^[\w.-]+\/[\w.-]+$/.test(repository) && /^[a-f0-9]{40}$/.test(sha), 'Invalid release repository or commit')
  const verified = []

  for (const [workflow, expectedJobs] of Object.entries(requiredWorkflows)) {
    const result = getJson(`/repos/${repository}/actions/workflows/${workflow}/runs`, {
      branch: 'main', event: 'push', head_sha: sha, per_page: '100',
    })
    const runs = result.workflow_runs
    assert(Array.isArray(runs) && runs.length > 0 && result.total_count === runs.length,
      `${workflow}: missing or incomplete main push run list for ${sha}`)
    assert(runs.every(run => exactPush(run, repository, sha, workflow) && Number.isInteger(run.run_number)),
      `${workflow}: unexpected workflow run identity`)
    const latest = [...runs].sort((a, b) => b.run_number - a.run_number)[0]
    assert(Number.isInteger(latest.id) && Number.isInteger(latest.run_attempt)
      && latest.status === 'completed' && latest.conclusion === 'success',
    `${workflow}: latest run ${latest.id} is ${latest.status}/${latest.conclusion}, not successful`)

    // Use filter=latest so successful jobs retained from an earlier attempt
    // are included after GitHub's "Re-run failed jobs" operation.
    const jobResult = getJson(`/repos/${repository}/actions/runs/${latest.id}/jobs`, {
      filter: 'latest', per_page: '100',
    })
    const jobs = jobResult.jobs
    assert(Array.isArray(jobs) && jobs.length === expectedJobs.length && jobResult.total_count === jobs.length,
      `${workflow}: missing or unexpected jobs (expected ${expectedJobs.length})`)
    for (const name of expectedJobs) {
      const matches = jobs.filter(job => job.name === name)
      assert(matches.length === 1 && matches[0].run_id === latest.id && matches[0].head_sha === sha
        && matches[0].status === 'completed' && matches[0].conclusion === 'success',
      `${workflow}: required job "${name}" did not succeed on ${sha}`)
    }

    // Reject a retry that started while we were reading the job evidence.
    const confirmed = getJson(`/repos/${repository}/actions/runs/${latest.id}`, {})
    assert(exactPush(confirmed, repository, sha, workflow) && confirmed.id === latest.id
      && confirmed.run_attempt === latest.run_attempt
      && confirmed.status === 'completed' && confirmed.conclusion === 'success',
    `${workflow}: run changed while checking release evidence; retry after it completes`)
    verified.push({ workflow, runId: latest.id, attempt: latest.run_attempt, jobs: jobs.length })
  }

  return verified
}

function getGithubJson(path, query) {
  const args = ['api', '--method', 'GET', path]
  for (const [key, value] of Object.entries(query)) args.push('-f', `${key}=${value}`)
  return JSON.parse(execFileSync('gh', args, {
    encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
  }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const evidence = verifyReleaseCi(process.env.GITHUB_REPOSITORY, process.argv[2], getGithubJson)
    for (const { workflow, runId, attempt, jobs } of evidence) {
      console.log(`${workflow}: ${jobs}/${jobs} passed, attempt ${attempt}, https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${runId}`)
    }
  } catch (error) {
    console.error(`Release CI gate blocked: ${error.message}`)
    process.exitCode = 1
  }
}
