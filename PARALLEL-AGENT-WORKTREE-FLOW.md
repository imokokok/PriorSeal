# Parallel agent worktree flow

Use one branch and one worktree for each implementation task. A worktree isolates Git state and build output; the shared worktree tool coordinates path ownership, dependency setup, PR checks and cleanup.

## Start work in parallel

From the PriorSeal repository root, create each task with its planned paths:

```sh
node ~/Documents/insight/scripts/worktree.mjs create <slug> \
  --paths "src/feature-a/**,server/feature-a.ts" \
  --goal "Implement feature A"
```

Create tasks from the latest fetched `main`. Concurrent create commands share one origin fetch; a create within 10 seconds reuses those fresh refs. The tool records the path claim before dependency setup, then releases its repository lock while it installs or reuses dependencies. Other agents can reserve disjoint paths and start at the same time.

For documentation-only changes, use `--type docs` or `--no-deps` and declare only documentation paths. This links the primary formatting tools when they exist. If the primary checkout has no `node_modules`, creation still succeeds without installing or mounting dependencies. Docs tasks skip unrelated workspace and nested installs and do not link local environment files. Before `ship`, run `deps <slug> --isolate` if no `node_modules` is available so commit and formatting hooks can run; required PR checks still apply. Use `deps <slug> --isolate` before expanding the task into code.

Split requests into small changes with clear file ownership. Keep hot shared files, central exports, top-level configuration, generated bundles, migrations, `package.json` files and lockfiles with one owner at a time. Agents can build independent modules while that owner handles serial files, then one integration task can connect the modules.

New tasks need explicit paths. Ship checks every changed file against the task's claim. Expand a claim only after checking it against other active tasks; never use `--override` to bypass a real overlap.

## Dependencies

PriorSeal uses npm workspaces. Workspace packages use the root install because their `node_modules` links point back into the checkout. The tool can copy-on-write clone a matching install from the primary checkout or another active task worktree, including when the primary checkout is on a different branch. If the filesystem cannot clone, it installs privately using npm's local package cache. Independent nested packages can reuse a fingerprint-matched shared cache.

Dependency fingerprints include package manifests, lockfiles, Node version, platform and install settings. A shared symlink or cache is only reused when that fingerprint matches. For independent nested packages, an active task with a valid matching install can seed the shared cache by copy-on-write clone, avoiding another npm install. Before changing any dependency manifest, declare it at create time and use `--install`, or run `deps <slug> --isolate` before npm install. Never install through the shared `node_modules` symlink.

Use `cost` to review logical checkout sizes, shared cache sizes and isolated trees. APFS copy-on-write clones can use less physical storage than their logical size. Use `cache-cleanup` for a dry run of old unreferenced caches; add `--apply` only when those caches should be removed.

## Ship without occupying the agent

Run the task's required checks in its own worktree, then submit it:

```sh
node ~/Documents/insight/scripts/worktree.mjs ship <slug> \
  --message "feat: short description"
```

`ship` verifies dependency compatibility, the path claim and the existing Git author/committer. It commits and pushes, opens or updates the PR, checks active PRs for path and line overlap, then enables auto-merge. It returns while required checks run, so an agent does not occupy a session waiting on CI or a deployment.

Use `status` and `queue` to inspect PR/check state. If GitHub reports a real merge conflict, rebase only that branch in its own worktree. After merge, `status` shows `merged-cleanup`; run `finish <slug>` to remove the clean worktree, branch and claim. Use `ship <slug> --wait` only when a release coordinator needs to wait for the merge before continuing.

The tool fails closed if it cannot fetch the base or list open PRs for collision checks. `--no-fetch` requires a verified full commit SHA. Production settings remain governed by the repository's existing release-check and deployment gates.
