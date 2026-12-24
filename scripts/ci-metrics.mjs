// scripts/ci-metrics.mjs
//
// CI timing report from the public CircleCI API (read-only, no token).
//
//   node scripts/ci-metrics.mjs                      workflow + per-job p50/p95, last 30 runs on main
//   node scripts/ci-metrics.mjs --branch my-branch   same, for one branch
//   node scripts/ci-metrics.mjs --limit 60           sample size
//   node scripts/ci-metrics.mjs --suites             per-file Nightwatch time, latest run on the branch
//   node scripts/ci-metrics.mjs --steps <job-number> step durations for one job
//
// Override the project with CIRCLE_PROJECT=gh/<org>/<repo>.

const PROJECT = process.env.CIRCLE_PROJECT || 'gh/node-on-fhir/core';
const API = 'https://circleci.com/api';
const args = process.argv.slice(2);

function option(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) { return fallback; }
  return args[index + 1];
}

async function getJson(url) {
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) { throw new Error(`${response.status} ${response.statusText} for ${url}`); }
  return response.json();
}

async function getAllPages(url) {
  const items = [];
  let pageToken = null;
  do {
    const separator = url.includes('?') ? '&' : '?';
    const page = await getJson(pageToken ? `${url}${separator}page-token=${pageToken}` : url);
    items.push(...(page.items || []));
    pageToken = page.next_page_token;
  } while (pageToken);
  return items;
}

function seconds(start, stop) {
  if (!start || !stop) { return null; }
  return (new Date(stop) - new Date(start)) / 1000;
}

function percentile(values, fraction) {
  const sorted = values.filter(function(value) { return value !== null; }).sort(function(a, b) { return a - b; });
  if (sorted.length === 0) { return null; }
  return sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))];
}

function minutes(value) {
  return value === null ? '   -' : (value / 60).toFixed(2).padStart(5);
}

async function recentWorkflows(branch, limit) {
  const workflows = [];
  let pageToken = null;
  while (workflows.length < limit) {
    const query = `branch=${encodeURIComponent(branch)}${pageToken ? `&page-token=${pageToken}` : ''}`;
    const page = await getJson(`${API}/v2/project/${PROJECT}/pipeline?${query}`);
    for (const pipeline of page.items || []) {
      const found = await getJson(`${API}/v2/pipeline/${pipeline.id}/workflow`);
      for (const workflow of found.items || []) {
        workflows.push({ ...workflow, pipelineNumber: pipeline.number });
      }
      if (workflows.length >= limit) { break; }
    }
    pageToken = page.next_page_token;
    if (!pageToken) { break; }
  }
  return workflows.slice(0, limit);
}

async function reportDurations(branch, limit) {
  const workflows = (await recentWorkflows(branch, limit)).filter(function(workflow) {
    return workflow.stopped_at && workflow.status !== 'canceled';
  });
  const durations = workflows.map(function(workflow) { return seconds(workflow.created_at, workflow.stopped_at); });
  const failed = workflows.filter(function(workflow) { return workflow.status !== 'success'; }).length;
  console.log(`${PROJECT}  branch=${branch}  finished workflows=${workflows.length}  not successful=${failed}`);
  console.log(`push to last check (min): p50 ${minutes(percentile(durations, 0.5))}  p95 ${minutes(percentile(durations, 0.95))}`);

  const byJob = {};
  for (const workflow of workflows) {
    const jobs = await getAllPages(`${API}/v2/workflow/${workflow.id}/job`);
    for (const job of jobs) {
      const entry = byJob[job.name] || (byJob[job.name] = { durations: [], failed: 0 });
      entry.durations.push(seconds(job.started_at, job.stopped_at));
      if (job.status === 'failed') { entry.failed += 1; }
    }
  }
  console.log('\njob                          runs  failed   p50    p95  (min)');
  Object.entries(byJob)
    .sort(function(a, b) { return percentile(b[1].durations, 0.5) - percentile(a[1].durations, 0.5); })
    .forEach(function([name, entry]) {
      console.log(`${name.padEnd(28)} ${String(entry.durations.length).padStart(4)}  ${String(entry.failed).padStart(6)}  ${minutes(percentile(entry.durations, 0.5))}  ${minutes(percentile(entry.durations, 0.95))}`);
    });
}

async function reportSuites(branch) {
  const workflows = (await recentWorkflows(branch, 5)).filter(function(workflow) { return workflow.stopped_at; });
  if (workflows.length === 0) { throw new Error(`no finished workflow found on ${branch}`); }
  const workflow = workflows[0];
  console.log(`pipeline #${workflow.pipelineNumber}  status=${workflow.status}  total ${minutes(seconds(workflow.created_at, workflow.stopped_at))} min`);
  const jobs = await getAllPages(`${API}/v2/workflow/${workflow.id}/job`);
  for (const job of jobs) {
    if (!job.job_number) { continue; }
    const tests = await getAllPages(`${API}/v2/project/${PROJECT}/${job.job_number}/tests`);
    if (tests.length === 0) { continue; }
    const byFile = {};
    for (const test of tests) {
      const key = test.file || test.classname;
      byFile[key] = (byFile[key] || 0) + (test.run_time || 0);
    }
    const total = Object.values(byFile).reduce(function(sum, value) { return sum + value; }, 0);
    console.log(`\n${job.name}  job ${minutes(seconds(job.started_at, job.stopped_at))} min  tests ${total.toFixed(0)} s`);
    Object.entries(byFile)
      .sort(function(a, b) { return b[1] - a[1]; })
      .forEach(function([file, time]) { console.log(`  ${time.toFixed(0).padStart(4)} s  ${file}`); });
  }
}

async function reportSteps(jobNumber) {
  const job = await getJson(`${API}/v1.1/project/${PROJECT.replace(/^gh\//, 'github/')}/${jobNumber}`);
  console.log(`job ${jobNumber}  ${job.workflows ? job.workflows.job_name : ''}  status=${job.status}`);
  for (const step of job.steps || []) {
    const millis = (step.actions || []).reduce(function(sum, action) { return sum + (action.run_time_millis || 0); }, 0);
    console.log(`  ${(millis / 1000).toFixed(1).padStart(6)} s  ${step.name}`);
  }
}

const branch = option('--branch', 'main');
try {
  if (args.includes('--steps')) {
    await reportSteps(option('--steps'));
  } else if (args.includes('--suites')) {
    await reportSuites(branch);
  } else {
    await reportDurations(branch, Number(option('--limit', 30)));
  }
} catch (error) {
  console.error(`ci-metrics failed: ${error.message}`);
  process.exit(1);
}
