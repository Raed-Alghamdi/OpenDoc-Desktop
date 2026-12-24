#!/usr/bin/env node
// Is the daily upstream check about to be switched off? GitHub disables a scheduled workflow in a public repository after 60 days
// without activity, and that check is what brings OpenDoc's fixes to users. upstream-watch.yml asks once a day; when the newest
// commit on the default branch is older than 50 days, the owner gets an issue that says what stops and how to keep it going.
//
// Usage:
//   node desktop/release/keepalive.mjs --newest <ISO date of the newest commit> --issues <file> --out <issue.md>
//        [--owner <login>] [--repository <owner/name>] [--branch <name>] [--now <ISO date>]
// <file> is what `gh issue list --state all --json number,title,state,author` prints. With $GITHUB_OUTPUT set, `action`, `title` and
// `numbers` are also written there. This script reads and writes files only: the workflow does what `action` says.
//   create  open the issue                          update  rewrite the text of the open issue `numbers`
//   close   a commit arrived: close `numbers`       none    nothing to do
// The title names the day the schedule stops, so there is one issue per quiet spell: one the owner closed is not opened again.
// Anyone can open an issue with that title in a public repository, so another person's issue counts for nothing: it would hide
// the warning (closed), or be rewritten or closed by this job (open).
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const DAY = 24 * 60 * 60 * 1000;
export const WARN_AFTER_DAYS = 50;
export const DISABLE_AFTER_DAYS = 60;
export const TITLE_START = '[schedule] The daily upstream check stops on ';

const date = (value) => {
  const found = new Date(value);
  if (!value || Number.isNaN(found.getTime())) throw new Error(`"${value}" is not a date.`);
  return found;
};
const day = (value) => value.toISOString().slice(0, 10);

export function keepalive({ newest, now = new Date(), issues = [], owner = '', repository = '', branch = 'roadmap' }) {
  const last = date(newest);
  const days = Math.max(0, Math.floor((date(now) - last) / DAY));
  const stranger = (issue) => issue.author?.is_bot === false && issue.author.login !== owner;
  const ours = issues.filter((issue) => issue.title.startsWith(TITLE_START) && !stranger(issue));
  const open = ours.filter((issue) => String(issue.state).toUpperCase() === 'OPEN');
  if (days <= WARN_AFTER_DAYS) {
    return { days, action: open.length ? 'close' : 'none', numbers: open.map((issue) => issue.number), title: '', body: '' };
  }
  const disabled = new Date(last.getTime() + DISABLE_AFTER_DAYS * DAY);
  const stops = day(disabled);
  const title = `${TITLE_START}${stops}`;
  const existing = ours.find((issue) => issue.title === title);
  const where = repository ? ` --repo ${repository}` : '';
  // Past that day this still runs when the enable call restarted GitHub's count, so the text must not promise a day gone by.
  const risk = date(now) < disabled
    ? `On ${stops} GitHub switches off the daily upstream check, because it disables scheduled workflows after ${DISABLE_AFTER_DAYS} days without activity.`
    : `GitHub disables scheduled workflows after ${DISABLE_AFTER_DAYS} days without activity. The daily upstream check still ran today, past that limit, but it can be switched off at any time.`;
  const body = [
    ...(owner ? [`@${owner}`, ''] : []),
    `The newest commit on \`${branch}\` is from ${day(last)}, ${days} days ago. ${risk} From then on new OpenDoc releases are not brought into the app, and nothing says so.`,
    '',
    `**To keep it going, push one commit to \`${branch}\`.** An empty one is enough:`,
    '',
    '```sh',
    `git switch ${branch} && git pull && git commit --allow-empty -m "Keep the daily upstream check running" && git push`,
    '```',
    '',
    `If it is already off: \`gh workflow enable upstream-watch.yml${where}\`, or **Enable workflow** on the Actions page.`,
    '',
    'This issue closes by itself once a commit arrives.',
  ].join('\n');
  if (!existing) return { days, action: 'create', numbers: [], title, body: `${body}\n` };
  const isOpen = open.includes(existing);
  return { days, action: isOpen ? 'update' : 'none', numbers: isOpen ? [existing.number] : [], title, body: `${body}\n` };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ strict: true, options: Object.fromEntries(['newest', 'issues', 'out', 'owner', 'repository', 'branch', 'now'].map((name) => [name, { type: 'string' }])) });
  if (!values.newest || !values.issues || !values.out) {
    console.error('usage: keepalive.mjs --newest <ISO date> --issues <file> --out <issue.md> [--owner <login>] [--repository <owner/name>] [--branch <name>] [--now <ISO date>]');
    process.exit(2);
  }
  const report = keepalive({ ...values, issues: JSON.parse(readFileSync(values.issues, 'utf8')), now: values.now ?? new Date() });
  writeFileSync(values.out, report.body);
  const outputs = { action: report.action, title: report.title, numbers: report.numbers.join(' '), days: report.days };
  console.log(JSON.stringify(outputs));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`).join(''));
}
