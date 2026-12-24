#!/usr/bin/env node
// GitHub had no machine for a job: not a red check, and no reason to wait for a person. A job that no machine picked up within 15
// minutes is dropped, and under a shortage of Macs that is most releases. upstream-watch.yml asks this file whether a run failed
// only for that reason; ask-again.yml asks it whether to have the failed jobs run again. Pure functions over what GitHub's API says.
//
// Usage (ask-again.yml; the files are what `gh api` printed):
//   node desktop/release/machines.mjs ask --run <run.json> --jobs <jobs.json> --head <commit.json> --runs <runs.json>
//        --repository <owner/name> [--try <n>]
// --jobs is every page of the run's last try (`gh api --paginate --slurp`), --head the commit its branch or tag points to now, and
// --runs the newest runs of the same workflow. It prints `action` (ask or leave) and `say`, one sentence that says why; with
// $GITHUB_OUTPUT set they are also written there. Anything it cannot read means `leave`: the next daily run starts afresh.
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

// The tries of one run, the first included. One takes about 17 minutes (15 of them waiting), so the daily run goes on until about
// noon UTC. desktop.yml and verify.yml list the even numbers up to here (a test keeps them in step).
export const TRIES = 30;
// A dropped job waited 15 minutes or more. One that a newer push or a person cancelled while it waited, or one whose label GitHub
// has retired (completed at once), looks the same otherwise, and must be told as a failure.
export const WAITED_MINUTES = 10;

const WATCH = '.github/workflows/upstream-watch.yml';
const WORKFLOWS = [WATCH, '.github/workflows/desktop.yml', '.github/workflows/verify.yml'];
// The watch's jobs that are no part of a release: their failure never counts, for or against.
const SIDE_JOBS = ['electron', 'keepalive', 'quiet', 'again'];

export function missingMachine(job) {
  return job.status === 'completed' && job.conclusion === 'cancelled' && job.runner_id === 0 && !job.runner_name
    && Array.isArray(job.steps) && job.steps.length === 0
    && Date.parse(job.completed_at) - Date.parse(job.started_at) >= WAITED_MINUTES * 60 * 1000;
}

const passed = (job) => job.status === 'completed' && (job.conclusion === 'success' || job.conclusion === 'skipped');

// green: every job passed or was skipped. waiting: the only ones that did not are missing a machine. red: anything else.
export function jobsVerdict(jobs) {
  const rest = jobs.filter((job) => !passed(job));
  if (!jobs.length) return 'red';
  if (!rest.length) return 'green';
  return rest.every(missingMachine) ? 'waiting' : 'red';
}

// The API's answer, one page or all of them, as a list of jobs. It throws unless the list is whole.
export function readJobs(answer) {
  const pages = Array.isArray(answer) ? answer : [answer];
  const jobs = pages.flatMap((page) => (Array.isArray(page?.jobs) ? page.jobs : []));
  if (!pages.length || pages.some((page) => !Array.isArray(page?.jobs)) || jobs.length !== pages[0].total_count) throw new Error('This is not a whole list of jobs.');
  return jobs;
}

// The watch's own run, seen from its finish job: only the two called workflows count. `verify` and `desktop` are GitHub's results
// for them, which must not contradict the list. `mac` says whether every missing machine was a Mac.
export function watchVerdict(jobs, results) {
  let waiting = false;
  let mac = true;
  for (const [name, result] of Object.entries(results)) {
    const called = jobs.filter((job) => String(job.name).startsWith(`${name} / `));
    const verdict = jobsVerdict(called);
    if (verdict === 'red' || (verdict === 'green') !== (result === 'success')) return { machines: 'red', mac: false };
    if (verdict === 'waiting') {
      waiting = true;
      mac &&= called.filter(missingMachine).every((job) => (job.labels ?? []).some((label) => label.startsWith('macos')));
    }
  }
  return waiting ? { machines: 'waiting', mac } : { machines: 'green', mac: false };
}

// Whether to have a run's failed jobs run again. `attempt` is the try that asked for it (none when a person did), `head` the commit
// the run's branch or tag points to now, `runs` the newest runs of the same workflow.
export function askAgain({ run, jobs, head, runs, repository, attempt }) {
  const leave = (why) => ({ action: 'leave', say: `Not asked again: ${why}.` });
  const workflow = String(run?.path ?? '').split('@')[0];
  if (!WORKFLOWS.includes(workflow)) return leave('this is not a run of Desktop, Verify OpenDoc or Upstream watch');
  if (run.repository?.full_name !== repository || run.head_repository?.full_name !== repository) return leave('the run is of code from another repository');
  if (attempt && Number(attempt) !== run.run_attempt) return leave(`try ${run.run_attempt} has been started meanwhile`);
  if (run.status !== 'completed') return leave('the run has not ended');
  // A run that a person cancelled or a newer push replaced ends as "cancelled", one with a dropped job as "failure".
  if (run.conclusion !== 'failure') return leave(`the run ended as ${run.conclusion}, not as a failure`);
  const counted = workflow === WATCH ? jobs.filter((job) => !SIDE_JOBS.includes(job.name)) : jobs;
  if (jobsVerdict(counted) !== 'waiting') return leave('something other than a missing machine is wrong, or nothing is');
  if (!(run.run_attempt < TRIES)) return leave(`all ${TRIES} tries are used up`);
  if (!head || head !== run.head_sha) return leave(`${run.head_branch} has moved on since this run`);
  if (workflow === WATCH && !(Array.isArray(runs) && runs.every((other) => other.run_number <= run.run_number))) return leave('there is a newer run of the watch');
  return { action: 'ask', say: `Asked for the jobs that got no machine: that will be try ${run.run_attempt + 1} of ${TRIES}.` };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({ args: rest, strict: true, options: Object.fromEntries(['run', 'jobs', 'head', 'runs', 'repository', 'try'].map((name) => [name, { type: 'string' }])) });
  if (command !== 'ask' || !values.run || !values.jobs || !values.repository) {
    console.error('usage: machines.mjs ask --run <file> --jobs <file> --head <file> --runs <file> --repository <owner/name> [--try <n>]');
    process.exit(2);
  }
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
  let answer;
  try {
    answer = askAgain({
      run: read(values.run), jobs: readJobs(read(values.jobs)), head: read(values.head).sha, runs: read(values.runs).workflow_runs,
      repository: values.repository, attempt: values.try,
    });
  } catch {
    answer = { action: 'leave', say: 'Not asked again: GitHub’s answer about the run could not be read.' };
  }
  console.log(JSON.stringify(answer));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `action=${answer.action}\nsay=${answer.say.replace(/\r?\n/g, ' ')}\n`);
}
