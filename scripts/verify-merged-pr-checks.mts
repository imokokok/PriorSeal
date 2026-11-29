import { appendFile } from "node:fs/promises";

const REQUIRED_CHECK = "release-check";
const REQUIRED_WORKFLOW = ".github/workflows/ci.yml";
const REQUIRED_APP_ID = 15368;

const apiBase = process.env.GITHUB_API_URL ?? "https://api.github.com";
const repository = process.env.GITHUB_REPOSITORY;
const releaseSha = process.env.GITHUB_SHA;
const token = process.env.GITHUB_TOKEN;

if (!repository || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
  fail("GITHUB_REPOSITORY must be a valid owner/repository name");
}
if (!releaseSha || !/^[0-9a-f]{40}$/.test(releaseSha)) {
  fail("GITHUB_SHA must be a full lowercase commit SHA");
}
if (!token) fail("GITHUB_TOKEN must be set");

function fail(message: string): never {
  console.error(`::error::${message}`);
  process.exit(1);
}

async function api(path: string): Promise<unknown> {
  const response = await fetch(`${apiBase}${path}`, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "user-agent": "priorseal-deploy-gate",
      "x-github-api-version": "2022-11-28",
    },
  });
  if (!response.ok) {
    fail(
      `GET ${path} failed with ${response.status}: ${await response.text()}`,
    );
  }
  return response.json();
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(`${label} is not a JSON object`);
  }
  return value as Record<string, unknown>;
}

function sha(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^[0-9a-f]{40}$/.test(value)) {
    fail(`${label} is not a full lowercase commit SHA`);
  }
  return value;
}

function actionsRunId(detailsUrl: unknown): string | null {
  if (typeof detailsUrl !== "string") return null;
  try {
    return (
      new URL(detailsUrl).pathname.match(
        /\/actions\/runs\/(\d+)(?:\/|$)/,
      )?.[1] ?? null
    );
  } catch {
    return null;
  }
}

const pullsValue = await api(
  `/repos/${repository}/commits/${releaseSha}/pulls?per_page=100`,
);
if (!Array.isArray(pullsValue))
  fail("GitHub returned an invalid merged-PR list");
const pulls = pullsValue.map((value) => object(value, "Merged pull request"));
const candidates = pulls.filter(
  (pull) =>
    pull.state === "closed" &&
    typeof pull.merged_at === "string" &&
    pull.merge_commit_sha === releaseSha &&
    object(pull.base, "Pull request base").ref === "main",
);
if (candidates.length !== 1) {
  fail(
    `${releaseSha} must be the merge commit of exactly one merged main pull request; found ${candidates.length}. ` +
      "Refusing to deploy a commit that was not validated by the PR release gate.",
  );
}

const pull = candidates[0];
const head = object(pull.head, `PR #${String(pull.number)} head`);
const headSha = sha(head.sha, `PR #${String(pull.number)} head SHA`);
const number = pull.number;
if (!Number.isSafeInteger(number) || (number as number) < 1) {
  fail("Merged pull request has an invalid number");
}

// A rebase can rewrite commit SHA while preserving the exact source tree.
// Require that the merged release tree is the tree whose required PR gate ran.
const [releaseCommitValue, testedCommitValue] = await Promise.all([
  api(`/repos/${repository}/git/commits/${releaseSha}`),
  api(`/repos/${repository}/git/commits/${headSha}`),
]);
const releaseCommit = object(releaseCommitValue, "Release commit");
const testedCommit = object(testedCommitValue, "PR head commit");
const releaseTree = sha(
  object(releaseCommit.tree, "Release tree").sha,
  "Release tree SHA",
);
const testedTree = sha(
  object(testedCommit.tree, "PR head tree").sha,
  "PR head tree SHA",
);
if (releaseTree !== testedTree) {
  fail(
    `Release tree ${releaseTree} differs from PR #${String(number)} tested tree ${testedTree}; ` +
      "refusing to deploy an unvalidated source tree.",
  );
}

const checksValue = await api(
  `/repos/${repository}/commits/${headSha}/check-runs` +
    `?check_name=${encodeURIComponent(REQUIRED_CHECK)}&filter=all&per_page=100`,
);
const checks = object(checksValue, "Required-check response");
if (!Array.isArray(checks.check_runs))
  fail("GitHub returned no valid required-check list");
const runs = checks.check_runs.map((value) =>
  object(value, "Required check run"),
);
const startedAt = (run: Record<string, unknown>): number => {
  const value = Date.parse(String(run.started_at ?? run.created_at ?? ""));
  return Number.isFinite(value) ? value : 0;
};
runs.sort(
  (left, right) =>
    startedAt(right) - startedAt(left) || Number(right.id) - Number(left.id),
);

let expectedRun: Record<string, unknown> | undefined;
let expectedWorkflow: Record<string, unknown> | undefined;
for (const run of runs) {
  const app = object(run.app, `Check run ${String(run.id)} app`);
  if (app.id !== REQUIRED_APP_ID) continue;
  const runId = actionsRunId(run.details_url);
  if (!runId) continue;
  const workflowValue = await api(`/repos/${repository}/actions/runs/${runId}`);
  const workflow = object(workflowValue, `Actions workflow run ${runId}`);
  const sourceRepo = object(
    workflow.repository,
    `Actions workflow run ${runId} repository`,
  );
  if (
    workflow.path === REQUIRED_WORKFLOW &&
    workflow.event === "pull_request" &&
    workflow.head_sha === headSha &&
    typeof sourceRepo.full_name === "string" &&
    sourceRepo.full_name.toLowerCase() === repository.toLowerCase()
  ) {
    expectedRun = run;
    expectedWorkflow = workflow;
    break;
  }
}

if (!expectedRun || !expectedWorkflow) {
  fail(
    `No ${REQUIRED_CHECK} check from ${REQUIRED_WORKFLOW} on PR #${String(number)} head ${headSha}; ` +
      "refusing to deploy.",
  );
}
if (
  expectedRun.status !== "completed" ||
  expectedRun.conclusion !== "success"
) {
  fail(
    `The newest PR ${REQUIRED_CHECK} check is ${String(expectedRun.status)}/${String(expectedRun.conclusion)}; ` +
      "refusing to deploy.",
  );
}
if (
  expectedWorkflow.status !== "completed" ||
  expectedWorkflow.conclusion !== "success"
) {
  fail(
    `The source Actions run is ${String(expectedWorkflow.status)}/${String(expectedWorkflow.conclusion)}; ` +
      "refusing to deploy.",
  );
}

const workflowId = expectedWorkflow.id;
if (!Number.isSafeInteger(workflowId) || (workflowId as number) < 1) {
  fail("The verified PR check has no valid Actions run ID");
}
if (process.env.GITHUB_OUTPUT) {
  await appendFile(
    process.env.GITHUB_OUTPUT,
    `ci_run_id=${String(workflowId)}\npr_number=${String(number)}\npr_head_sha=${headSha}\ntree_sha=${releaseTree}\n`,
  );
}

console.log(
  `Deploy gate OK: release ${releaseSha} is PR #${String(number)}'s merged commit; ` +
    `tree ${releaseTree} matches tested head ${headSha}; ${REQUIRED_CHECK} passed in Actions run ${String(workflowId)}.`,
);
