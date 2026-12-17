# Contributing to DSH TermCode

## Before opening a pull request

Use Linux x64 and Node.js 24.9 or newer with npm. Run from the repository root:

```sh
unset DSH_TEST_CHECKOUT
npm test
npm pack --dry-run
```

`npm test` runs `node --test *.test.mjs`. The fixtures use Node built-ins and the transport checked into `vendor/neotui`. No npm install, sibling checkout, running DSH Host or credentials are needed. Leave `DSH_TEST_CHECKOUT` unset so the optional Host integration tests stay skipped. Check the package listing for unexpected files; the dry run does not publish anything.

## Native TUI changes

Use **Actions → CI → Run workflow** to run only the isolated native PTY job. Pushes and pull requests run only the Node tests and package check.

To reproduce locally, use a clean Linux x64 checkout with Bash, curl, tar, gzip, sha256sum, flock, Python 3.11+ and tmux. Setup downloads the pinned OpenCode source, Bun and native dependencies, so it needs network access. No global Bun or OpenCode installation is required.

```sh
bash native-tools/setup.sh
python3 server-smoke.py
python3 rename-smoke.py
python3 ui-smoke.py
```

These scripts drive the real TUI with synthetic DSH clients and temporary homes. Do not point them at a personal Host or supply a token.

Keep changes focused. Include a regression fixture for bug fixes and describe the behavior and checks you ran in your pull request. Exclude credentials, session data, terminal captures and generated native files.
