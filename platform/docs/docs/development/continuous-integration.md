---
sidebar_position: 8
sidebar_label: Continuous Integration
title: Continuous Integration
summary: Overview of OHIF's CI/CD setup using CircleCI and Netlify, detailing workflows for pull request checks, optional Docker image publishing, deployment to development/staging/production environments, and the release process for npm packages and documentation.
---

# Continuous Integration (CI)

This repository uses `CircleCI` and `Netlify` for Continuous integration.

## Deploy Previews

[Netlify Deploy previews][deploy-previews] are generated for every pull request.
They allow pull request authors and reviewers to "Preview" the OHIF Viewer as if
the changes had been merged.

Deploy previews can be configured by modifying the `netlify.toml` file in the
root of the repository. Some additional scripts/assets for netlify are included
in the root `.netlify` directory.

## Workflows

[CircleCI Workflows][circleci-workflows] are a set of rules for defining a
collection of jobs and their run order. They are self-documenting and their
configuration can be found in our CircleCI configuration file:
`.circleci/config.yml`.

### Workflow: PR_CHECKS

The PR_CHECKS workflow (Pull Request Checks) runs our automated unit and
end-to-end tests for every code check-in. These tests must all pass before code
can be merged to our `master` branch.

![PR_CHECKS](../assets/img/WORKFLOW_PR_CHECKS.png)

### Workflow: PR_OPTIONAL_DOCKER_PUBLISH

The PR_OPTIONAL_DOCKER_PUBLISH workflow allows for "manual approval" to publish
the pull request as a tagged docker image. This is helpful when changes need to
be tested with the Google Adapter before merging to `master`.

![PR_Workflow](../assets/img/WORKFLOW_PR_OPTIONAL_DOCKER_PUBLISH.png)

> NOTE: This workflow will fail unless it's for a branch on our `upstream`
> repository. If you need this functionality, but the branch is from a fork,
> merge the changes to a short-lived `feature/` branch on `upstream`

### Workflow: DEPLOY

The DEPLOY workflow deploys the OHIF Viewer when changes are merged to master.
It uses the Netlify CLI to deploy assets created as part of the repository's PWA
Build process (`yarn run build`). The workflow allows for "Manual Approval" to
promote the build to `STAGING` and `PRODUCTION` environments.

![WORKFLOW_DEPLOY](../assets/img/WORKFLOW_DEPLOY.png)

| Environment | Description                                                                        | URL                                           |
| ----------- | ---------------------------------------------------------------------------------- | --------------------------------------------- |
| Development | Always reflects latest changes on `master` branch.                                 | [Netlify][netlify-dev] / [OHIF][ohif-dev]     |
| Staging     | For manual testing before promotion to prod. Keeps development workflow unblocked. | [Netlify][netlify-stage] / [OHIF][ohif-stage] |
| Production  | Stable, tested, updated less frequently.                                           | [Netlify][netlify-prod] / [OHIF][ohif-prod]   |

### Workflow: RELEASE

The RELEASE workflow publishes our `npm` packages and creates the GitHub
Release. Unlike the workflows above, it runs on GitHub Actions, and its
configuration is [`.github/workflows/release.yml`][release-workflow].

A merge starts it:

- A merge to `master` releases the next beta, such as `3.14.0-beta.132`. npm
  gets it under the `beta` tag.
- A merge to a `release/*` branch releases a stable version, such as `3.13.19`,
  when its pull request wrote that version into `version.txt`. A maintainer
  approves the release before it is published. npm gets it under the `latest`
  tag.

Every package of a release carries the same version. A release runs in this
order:

1. It builds and packs the packages, and checks the packed files.
2. It writes the new version into every `package.json`, then pushes that commit
   and its tag, such as `v3.14.0-beta.132`.
3. It publishes the packed files to npm with
   [trusted publishing][npm-trusted-publishing]. No npm token is stored: npm
   trusts the workflow itself. Each package carries
   [provenance][npm-provenance], a record of the workflow run that published it.
4. It creates the GitHub Release for the tag.

When a release stops before npm has every package, the next run publishes the
packages that are missing, and takes no new version.

A pull request that changes the release's own files, or that sets the version
of a stable release, rehearses the release: it goes through the same steps, and
pushes and publishes nothing.

The `docker` images are built by CircleCI, in the workflows `DEPLOY_MASTER` and
`DEPLOY_RELEASE` of `.circleci/config.yml`. They wait for the tag of the
release, then build and push the `ohif/app` images of that version.

- Published packages: [`scripts/publish-dirs.json`][publish-dirs]
- Releases: https://github.com/OHIF/Viewers/releases
- Documentation: https://docs.ohif.org/

<!--
  LINKS
-->

<!-- prettier-ignore-start -->
[deploy-previews]: https://www.netlify.com/blog/2016/07/20/introducing-deploy-previews-in-netlify/
[circleci-workflows]: https://circleci.com/docs/2.0/workflows/
[netlify-dev]: https://ohif-dev.netlify.com
[netlify-stage]: https://ohif-stage.netlify.com
[netlify-prod]: https://ohif-prod.netlify.com
[ohif-dev]: https://viewer-dev.ohif.org
[ohif-stage]: https://viewer-stage.ohif.org
[ohif-prod]: https://viewer-prod.ohif.org
[release-workflow]: https://github.com/OHIF/Viewers/blob/master/.github/workflows/release.yml
[publish-dirs]: https://github.com/OHIF/Viewers/blob/master/scripts/publish-dirs.json
[npm-trusted-publishing]: https://docs.npmjs.com/trusted-publishers
[npm-provenance]: https://docs.npmjs.com/generating-provenance-statements
<!-- prettier-ignore-end -->
