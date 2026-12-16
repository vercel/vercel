# Single File Deployments

Current versions of Vercel CLI support deploying a single regular file with
`vercel <file>` or `vercel deploy <file>`. Only the selected file is uploaded,
under its original filename. Single-file deployments use static settings and do
not apply local build configuration.

A `.vercel` link never chooses the project, and none is written. The project is
chosen in this order:

1. `--project <name>` deploys to that project, creating it as a static project
   when it does not exist. A missing project ID (`prj_...`) is an error.
2. `VERCEL_PROJECT_ID` (with `VERCEL_ORG_ID`), when it is set. `VERCEL_ORG_ID`
   on its own only chooses the team.
3. A project named after the file (`report.md` deploys to `report`), created when
   it does not exist. An existing project with that name is reused only when it
   has exactly the settings a single-file deployment creates (no framework, no
   build or install command, no root directory, no output directory or `.` from
   older CLI versions, and no Git repository) and serves a single-file
   deployment, or nothing yet. Otherwise the CLI asks in a terminal, and fails
   without one, so a file never replaces an app or a folder site by accident. Pass `--project` to choose the
   project instead. `--dry` fails the same way, without asking.

Projects are looked up and created in the `--scope` team, else the
`VERCEL_ORG_ID` team, else your current team, else your account's default team.
AI agents running without a terminal never use your current or default team:
pass `--scope` (or set `VERCEL_ORG_ID`) unless your account has only one team.

If your CLI reports that single-file deployments have been removed, upgrade to a
version that includes restored support, or place the file in its own directory
and deploy that directory.

The `--prebuilt`, `--archive`, `--local-config`, and `--create-if-missing`
options require a directory.
Temporary deployments (`--temporary` without logging in) support a single file
only when it is an `.html` file.
Symbolic links and special files cannot be used as deployment paths.

The deployed file is publicly accessible. Files excluded by `.vercelignore` or
the default ignore list (such as `.env.local`) cannot be deployed, and hidden
files (such as `.env`) require confirmation or `--yes`.
