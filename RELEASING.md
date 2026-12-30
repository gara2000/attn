# Releasing sameboard

Every step here is the developer's (ADR 0011, decision 4).
Agents never publish, never push a tag and never start the `release` workflow.

The workflow is `.github/workflows/release.yml`.
A pushed tag `v*` starts it: it refuses a tag that is not `v` + the version in `package.json`, then builds, typechecks, runs `npm test` and `npm run check:package` (the tarball installed into an empty directory, its `sameboard --version` and `sameboard doctor` run).
Its second job waits in the protected environment `release` until you approve it, then publishes to npm with trusted publishing (no npm token stored anywhere, provenance added by npm) and creates the GitHub release with notes generated from the merged pull requests.

## Once

1. On npmjs.com, configure the trusted publisher of the package `sameboard` (its Settings, "Trusted Publisher", GitHub Actions):
   - Organization or user: `sameboard`
   - Repository: `sameboard`
   - Workflow filename: `release.yml` (the file name alone, not its path)
   - Environment name: `release`
   - Allowed: `npm publish`

   The fields are case-sensitive and npm does not check them when you save: a mistake shows only at the publish.
   npm also requires `repository.url` in `package.json` to match the repository exactly; it is `git+https://github.com/sameboard/sameboard.git`.
   A new configuration must be used by a successful publish within 2 days, or it lapses: configure it on the day of the first release through the workflow, or look again before that release.
2. On GitHub, in the repository's Settings, Environments, create the environment `release`:
   - Required reviewers: yourself (and "Prevent self-review" off, since you push the tag you approve).
   - Deployment branches and tags: "Selected branches and tags", a tag rule `v*` (the releases) and a branch rule `main` (the dry run).
3. Try it without publishing (below, "A dry run").
4. After the first release through the workflow has worked: on npmjs.com, the package's Settings, Publishing access, choose "Require two-factor authentication and disallow tokens" (npm recommends it; the trusted publisher keeps working), and revoke any npm token made for the publish by hand.

Can the trusted publisher be configured before a package's first publish?
No, per npm's documentation read on 30 Dec 2026: the `npm trust` command page says "Package must exist: The package you're configuring must already exist on the npm registry", and the npmjs.com page configures it from the package's own settings.
That is why 0.1.0 was published by hand (marketing#406); every later version goes through the workflow.

npm's other conditions, from the same pages: GitHub-hosted runners only, npm 11.5.1 or newer and Node 22.14 or newer (the workflow uses `.node-version`, Node 26, which ships a newer npm), and the job's `id-token: write` permission.

## Each release

1. On an up-to-date `main` with a clean tree (`git status`), with `main`'s checks green:
   `npm version <minor|patch>`
   It writes the version into `package.json` and `package-lock.json`, commits, and tags `vX.Y.Z`.
2. `git push --follow-tags`
   (Pushing to `main` directly needs your rights to bypass its protection; otherwise run `npm version` with `--no-git-tag-version` on a branch, merge its pull request, then tag the merge commit `git tag vX.Y.Z <commit>` and `git push origin vX.Y.Z`.)
3. In the repository's Actions, open the `release` run and approve its `publish` job once `check` is green.
4. Check: `npm view sameboard version` says the new version, and the GitHub release exists with its notes.
5. Upgrade your own copy: `npm i -g sameboard@latest`, then `sameboard restart`.

A tag that does not match `package.json` fails the `check` job and publishes nothing: delete it (`git push origin :refs/tags/<tag>`, `git tag -d <tag>`) and tag again.

## A dry run

`gh workflow run release` (or "Run workflow" in the Actions tab) runs the same two jobs on `main`, the approval in `release` included, but packs with `npm pack --dry-run` in place of `npm publish` and creates no GitHub release.
It checks the build, the tests, the package as installed and the environment's approval; only the exchange with npm itself is left to the first real release.

## The version rule

Semver below 1.0, tags `vX.Y.Z`:

- a minor (`npm version minor`) for a schema step, or a change in what the user types or sees (a command, an option, a screen);
- a patch (`npm version patch`) for fixes.

`sameboard --version` prints the version and the commit, which for a published build is the tag's.
