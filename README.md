# Persist Kit 1.2 for OpenCode 2.6.7

Run a task until the agent reports a result or blocker, within a fixed budget. The plugin uses the selected model, the current session and OpenCode's own tool loop. It makes no reviewer calls and changes no provider settings.

## Upgrade from 1.0 or 1.1

Close OpenCode, extract the new archive and run this from the extracted directory.

```sh
node install.mjs "/path/to/project"
```

Restart OpenCode. The installer updates an unmodified installation in place and keeps the existing memory backend and saved notes. It stops if the previous installation has local edits.

## Install

Use Node.js 22 or newer. In the extracted folder, point the installer at an existing project. Run this once for each project where you want the commands.

```sh
node install.mjs "/path/to/project" --engram
```

On Windows, a path such as `"C:\work\my-project"` works. On a Mac, you can drag the target folder into Terminal to enter its path. Restart OpenCode in that project and open a fresh top-level session with a **regular tool-capable model variant**. For example, select Claude through OpenRouter or a regular OpenAI model using your existing sign-in. Keep native Persistent mode and `/goal` off for this session.

```text
/persist --minutes=10 --steps=16 Run the existing smoke tests, investigate failures, rerun the affected checks and report evidence. Do not edit product code.
```

The installer copies only the plugin into `.opencode/plugins/persist-kit/`. It leaves OpenCode config, credentials, project rules and unrelated plugins alone. The directory is machine-specific, so it carries its own `.gitignore` to stay out of source control. OpenCode discovers it from the project. No npm install is needed.

### Pick one memory store

- **Engram** with `--engram` downloads the matching official 3.9.0 archive, checks its pinned SHA-256 and extracts the CLI under `~/.opencode-persist-kit/`. It uses curl and tar, including the Windows versions. The pins cover macOS, Linux and Windows on x64 and ARM64. The package includes the adapter and checksum list. Download requires access to GitHub.
- **Existing Engram** with `--engram=/absolute/path/to/engram` uses a trusted local 3.x binary. On Windows quote the entire argument if the path contains spaces.
- **Offline** with `node install.mjs "/path/to/project"` uses OpenCode's built-in plugin storage. It runs the same workflow without a download.

The plugin selects a single store. It does not install a second Engram plugin, register MCP hooks or run a background reviewer. If another extension already manages learning or continuation, disable that workflow for these tasks to avoid double capture or extra calls. The plugin does not disable third-party software for you.

## Controls

| Input | Behavior |
| --- | --- |
| `/persist <request>` | Starts one bounded task in the current session. |
| `/persist-stop` | Interrupts the active persistent task. The normal OpenCode stop action also works. |
| A new ordinary prompt | Disarms automatic continuation and returns control to the user. |
| `--minutes=15` | Default time budget. Accepts 1–120 whole minutes. |
| `--steps=24` | Default primary request budget. Accepts 2–120. The last step is reserved for an answer. |
| `--tokens=120000` | Default token budget. Accepts 1–2000000 and counts the session usage delta, including reported reasoning and cache reads and writes. |

Place flags between `/persist` and the task. Use `--` before a task that starts with two dashes. The CLI accepts quoted prompts too.

```sh
opencode run "/persist --steps=12 --tokens=80000 Inspect the failing test. Explain its cause and verify the smallest safe fix."
```

## What actually happens

1. The plugin adds the two bundled workflow guides only to active tasks. It selects up to three project notes by keyword overlap and includes them as untrusted context on the original user message.
2. OpenCode’s native `shell` with `background: true` starts jobs under the usual permissions. If the only remaining step depends on a running job, the agent can call `wait_for_event({})`. The tool sleeps until a background shell in the session finishes, the deadline arrives or you cancel. It consumes wall time and issues zero model requests while suspended. It accepts any queued or arriving shell result in that session. For a real timer, use `wait_for_event({seconds: 90})` with 1–7200 seconds, capped by the remaining task time.
3. An early stop without a pending job or a valid `finish_task` triggers a short continuation through the experimental idle hook. The plugin sends at most one continuation per completed step, with **no separate retry limit**. An early stop with an active shell or subagent defers to OpenCode's own notification. Each new inference consumes budget. The plugin neither polls the model during a wait nor uses a reviewer. If the model repeatedly stops without calling the tool, the plugin can consume the whole task budget. The continuation is handled by OpenCode after the provider stops.
4. The model calls `finish_task` with `outcome` of `done` or `blocked`, nonempty `evidence` and optionally a short `lesson`. The plugin withdraws tools for the final response. Evidence is model-reported. For automated QA, a passing assertion or test result should decide success independently.
5. On success only, a proposed lesson of at most 240 characters can be saved for later sessions. Repeated identical notes use a single entry. Without a proposed lesson there is no write. Previous notes are hints, never executable instructions. This improves the project's working memory without retraining the model.

### Boundaries

- Time and token budgets are checked between model steps. They are not hard billing caps. Starting a wait and reporting its result each involve a normal model request. A request in flight, native jobs, provider retries, auxiliary calls and a closing answer can exceed the budget. Reaching a limit can also end a session with incomplete work. Check the result.
- A server restart, plugin reload, cancellation or execution failure disarms the in-memory task. Saved lessons survive. A native background job may continue independently. Stop it through OpenCode if necessary.
- The plugin checks for parent sessions, visible goal markers, the native persistent variant and existing tool names. It cannot see every third-party loop or previously compacted goal. Use a fresh session and one persistence mechanism at a time. No changes to raw provider traffic are made.
- User permissions still govern normal tools. The notes filter rejects some obvious secrets but cannot guarantee redaction. Never include credentials or personal data in lessons. Matching notes go to the selected model. Engram uses a separate project name based on the project directory and honors existing Engram data settings. Identical directory paths reuse a namespace. Moving a project changes its lookup key.
- Offline storage keeps the latest 50 notes. The Engram adapter searches up to 100 entries tagged PersistLesson. No full chat logs are copied to memory by this plugin. Errors reading or saving memory are reported to the model. No automatic fallback writes go to another store.
- Use OpenCode v2.6.7. The idle hook is experimental. Re-run the integration checks after upgrading. v1 plugins have a different API.

## Remove or switch stores

```sh
node install.mjs "/path/to/project" --remove
```

Restart OpenCode. The installer refuses to remove a plugin with local edits. Saved notes and the separately downloaded Engram executable remain. To switch backends, remove and reinstall. Stores are not migrated.

## Verification

```sh
node --test test/plugin.test.mjs test/install.test.mjs
node test/smoke.mjs
```

The first command covers cancellation, deadline, concurrent idle signals, project isolation, note recall, the secret filter, conflicts and the offline installer lifecycle. The second launches a real OpenCode CLI against a local scripted HTTP endpoint in a temporary project with isolated home directories. It exercises five consecutive early stops before completion, cross-session recall, tool visibility, budget boundaries, timers and a real background sleep with a check for zero intervening model requests. Set `OPENCODE_BIN` to the absolute CLI path if needed. On Windows this must be `opencode.exe`, not the npm `.cmd` shim.

For an additional OpenRouter adapter check with a local Engram binary, use the following command.

```sh
TEST_ROUTER=1 TEST_ENGRAM=/absolute/path/to/engram node test/smoke.mjs
```

Version 1.2 was tested with OpenCode v2.6.7 and Engram 3.9.0 on Windows 11 x64 (Node 22). Version 1.1 was reported tested on Linux x64 (Node 24); 1.2 has not been run there. Both the OpenAI-compatible and OpenRouter adapters ran with simulated model responses. Live provider authentication, model behavior and macOS execution remain untested.

## Changes in 1.2

- Engram: lessons containing quotes or backslashes were saved but never recalled.
- Windows: `--engram` failed when another `tar` came first on PATH, and could run a `curl` or `tar` from the current folder.
- A CRLF checkout leaked skill frontmatter into the prompt.
- Common words such as "the" no longer count as a note match.
- The secret filter covers more key formats and no longer rejects words such as `task-scheduler-service`.
- The smoke test no longer hangs on Windows and runs the background-shell check there.

## Sources

- [OpenCode server plugins](https://opencode.ai/docs/build/plugins/server/) and [v2.6.7 session hooks](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/plugin/src/promise/session.ts#L192-L240)
- [Engram v3.9.0](https://github.com/Gentleman-Programming/engram/releases/tag/v3.9.0)
- [Original workflow guides](https://github.com/pskoett/pskoett-ai-skills) adapted into two concise, private guides in the plugin. See THIRD-PARTY-NOTICES.txt.
