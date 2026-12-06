# Development and releases

## Development

- Work on `develop` in private Gitea. Review and integrate feature and fix PRs there. Commit only when explicitly requested. A plain commit request authorizes a local commit. Review the whole worktree and relevant documentation first. Group changes by concern and use a bulleted body when context helps.
- Public contributors submit GitHub PRs from forks. Review their corresponding private Gitea PRs against `develop`.

## Release from main

1. Gitea `main` is the sole release source. On an explicit `release major`, `release minor`, or `release patch` request, fetch Gitea `main` and its tags. Determine the next three-part version from the latest release on that branch.
2. Create a private release branch **from the current Gitea `main` tip**. Apply only the selected, reviewed changes from development. Make the version bump and prepare the release notes on this release branch. Keep unrelated development work out of the release.
3. Run `npm test` on the complete release candidate. Submit one commit with the fetched `main` tip as its sole parent. Open a Gitea PR targeting `main` and request Kevin's review. If the candidate changes, rerun the tests and obtain fresh approval.
4. Squash-merge the approved release PR into Gitea `main`. Verify that the merged commit has the tested tree and create its annotated `vMAJOR.MINOR.PATCH` tag **on that merged main commit**. A development PR approval does not approve a release PR.
5. Publish the exact tree of the tagged Gitea `main` commit on GitHub as one commit whose sole parent is the previous public `main` tip. The initial v1.0.0 snapshot is the only parentless release. Push only the public `main` ref and an annotated version tag on that public commit. Never push private branches or development ancestry to GitHub.
6. Publish release notes on both forges. Verify the tags, release trees, public commit parent, and published refs. Bring released metadata back to `develop` while preserving its history and ongoing work. Deployment requires a separate request.
