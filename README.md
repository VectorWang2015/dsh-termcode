# DSH TermCode

[简体中文](README.zh-CN.md)

**DSH TermCode** (`dsh-termcode`, CLI `dtc`) is an unofficial terminal client for DeepSeek Harness (DSH) Web. It connects a customized OpenCode **v2.4.4** terminal UI to a running **DSH Web 0.2.2-rc.5** Host. You can start a conversation in the terminal and continue it in Web, or open an existing Web session from your project directory.

DSH runs the agent, calls the model, enforces permissions and stores sessions. TermCode translates between the UI and the Host through a local adapter. It does not start a second agent or write directly to the DSH database.

![Home screen with DSH model, mode and permission controls](docs/images/home.png)

![Session view with messages and activity details](docs/images/session.png)

Both screenshots use an isolated test fixture.

## Install from source

This is a pre-release source installation. Use **Linux x64**, **Node.js >= 24.9** and npm. Setup needs Bash, `curl`, `tar`, `sha256sum`, network access and a writable checkout. No sibling `dtu-minimal` checkout or global `opencode` installation is required.

Clone the repository with Git, then link the CLI from the checkout root:

```sh
git clone https://github.com/VectorWang2015/dsh-termcode.git
cd dsh-termcode
npm link
dtc setup
```

`npm link` registers `dtc`, `dsh-termcode` and the compatibility alias `dtu-oc`. Keep the checkout in place. If the shell cannot find `dtc`, check that `$(npm prefix -g)/bin` is on your `PATH`.

`dtc setup` prepares a local Bun runtime, the pinned OpenCode source, the DSH UI changes and the UI dependencies. It does **not** install or start DSH Web. Start the Host separately and configure your model provider there.

## Connect and resume

Run `dtc` **in the project you want DSH to work on**, not necessarily in the TermCode checkout. Choose one of these forms:

```sh
dtc                                       # local DSH Web, port 3080
dtc --attach 3080                         # explicit Host port
dtc -s "$DSH_SESSION_ID" --cwd "$PWD"    # resume in the current workspace
```

For the last example, set `DSH_SESSION_ID` to the **original session ID from DSH**, not a UI alias or an ID with an extra `ses_` prefix. `--cwd` defaults to the current directory. To open a session from elsewhere, pass its workspace root as `--cwd`.

`--attach` accepts a port or a loopback URL such as `http://127.0.0.1:3080`. At the hidden prompt, paste the launch URL or token issued by that DSH Web Host. This is **not** a model provider API key. For non-interactive authentication, supply the token through `DSH_TUI_TOKEN` in the launch environment only. If authentication fails, check the port and use the current credentials for that Host.

**Session missing?** Open **Ctrl+P → Switch session** and press **Ctrl+A** to toggle between the current workspace and all workspaces. Search by title, session ID, or workspace name. Archived sessions and subagents are excluded. Selecting a session keeps its original DSH workspace; new UI aliases last only for the current process.

## Send a message without launching the TUI

`dtc ls` lists non-archived root sessions across workspaces. Use the full ID, not a title or prefix. These commands require Node and a running Host, not `dtc setup`.

```sh
dtc ls --json
dtc send "$DSH_SESSION_ID" "Please report your progress" --queue --json
printf '%s\n' 'Review the latest changes' | dtc send "$DSH_SESSION_ID" -
```

For automation supply `DSH_TUI_TOKEN` in the process environment, or pipe the token or launch URL to `--token-stdin` instead of piping a message. Do not pass tokens as arguments. `send` starts an idle session or steers an active one; `--queue` waits in the target inbox for its next turn. The CLI exits after admission, not completion. The `[dtc send …]` prefix marks forwarded text, not a verified sender. The Host treats this as a user prompt, which can trigger tools and model usage. Only grant trusted callers access to the Host token.

## Work in the terminal

| Action | How |
| --- | --- |
| Start a session | Send the first prompt from the home screen. Home selections apply to the next new session. |
| Send images | Paste a PNG, JPEG, GIF or WebP image, optionally add text, then press **Enter**. Up to 20 images and 20 MiB combined per prompt. Host and model limits also apply. |
| Steer a running turn | Type the follow-up and press **Enter** while DSH is still working. |
| Switch or rename a session | **Ctrl+P** → **Switch session** or **Rename session**. |
| Choose a work mode | `/mode` or **Alt+M** before the first turn. The mode locks once the session starts. |
| Change permissions | `/permission` or **Shift+Tab**. Review the confirmation for elevated access. |
| Pick a model | `/models` also offers reasoning effort where supported. DSH may save the model as its default. |
| Use a skill | In a session, `/skills` inserts a skill name. Complete the prompt and send it. |
| Run a Host command | In a session, `/dsh` lists available commands. Check the command and arguments before confirming. |
| Inspect tool activity | DSH tools appear individually as they start. Click a row for a bounded preview of arguments and results. Context notices show the source, not the injected text. |

## Limits and security

- This is an experimental integration. It follows one session at a time and loads up to **400 recent events**, not the entire transcript. Use DSH Web for non-image attachments, older history and unsupported controls. Other Host or UI versions may not be compatible.
- The adapter listens on a random loopback port with a per-launch password. Keep it private. The UI uses a temporary home, so local preferences do not persist. This **does not sandbox the agent**: prompts, approvals and commands affect the real Host and workspace.
- Treat the launch URL and token as secrets. Use the hidden prompt rather than putting them in shell history. Never commit credentials, runtime profiles or unreviewed logs. Tool preview redaction is best effort; check screenshots and terminal recordings before sharing.
- If the connection drops after sending a prompt or approving an action, check the session in Web before retrying to avoid duplicate work.

## Tests

Run the adapter tests from the checkout root:

```sh
node --test *.test.mjs
```

The real Host test is skipped unless `DSH_TEST_CHECKOUT` points to a **built DSH Web 0.2.2-rc.5 source checkout**, not a running Host URL. Make sure `pnpm` is available to launch DSH, export the variable and rerun the command above. After `dtc setup`, Python 3 can also drive the terminal against an isolated Host and a local model fixture:

```sh
python3 integration-smoke.py
```

The smoke test checks terminal input, same-turn steering and session title changes from a second client. It does not require your normal Web token or provider credentials.

## License

See [LICENSE](LICENSE) for the project license and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party credits and licensing terms.
