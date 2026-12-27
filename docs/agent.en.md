# Built-in agent

[Home](../README.en.md)　[中文](agent.zh-CN.md)

The workbench includes an agent panel that can inspect and modify the current project and drive the live interface. It reuses the same project revisions, command receipts, undo history and semantic UI controls as the external CLI/agent workflow, without an additional Python or other runtime.

## Opening and configuration

The 0.3.0 desktop packages bundle the agent as an opt-in extension. It starts disabled on fresh installs and upgrades. Disabling it closes the panel, cancels running tasks and shuts down the agent endpoints. Local settings, task history and committed edits are preserved. The external CLI remains available independently.

1. Under **Settings → Extensions**, switch **智能体 (Agent)** from Disabled to Enabled and open a project.
2. Open the Window menu and click **智能体 (Agent)**, or choose **协作 → 智能体** from an editor area's editor-type menu.
3. Click **设置 (Settings)** and configure a provider:

| Provider | Description |
| --- | --- |
| Offline demo (`demo`, default) | No network or key required. It only calls the read-only `project_status` tool and summarizes the project; it never modifies the project. |
| OpenAI-compatible (`openai-compatible`) | Enter `baseUrl` (for example `http://127.0.0.1:8080/v1`) and a model name, plus an API key when needed. Standard `tools` / `tool_calls` requests are supported; streaming responses are rendered incrementally. |

The settings dialog supports Test Connection and Save. The API key is stored only in `agent-config.json` inside the local data directory; API responses, event streams and task records only expose a mask (for example `sk-…cdef`), never the plaintext key. Environment variables override the stored configuration: `ARACHNE_AGENT_PROVIDER`, `ARACHNE_LLM_BASE_URL`, `ARACHNE_LLM_MODEL`, `ARACHNE_LLM_API_KEY`, and so on.

Other options: `temperature`, `maxTokens` (0 means omitted), maximum steps, request timeout and retries, approval mode (mutations / all / none), record a checkpoint when a task starts, and automatically roll back when a task fails or is cancelled.

## Tools

The agent can only use the built-in tools below. Every mutating tool reads the current project revision; on a revision conflict it returns the conflict to the model without retrying over the user's edits.

| Tool | Risk | Description |
| --- | --- | --- |
| `project_status` | read | Project name, revision, workflow type, material slot / texture set layer counts, image document summary |
| `material_inspect` | read | Equivalent to `arachne material inspect`, for material slots and layers |
| `project_history` | read | Undo/redo history and current revision |
| `jobs_status` | read | Background preview/render/export jobs |
| `render_preview` | read | Submit a `paint-preview` job |
| `material_set` | mutate | Set color, metallic or roughness on a material slot/layer with changes and verification receipt |
| `paint_commands` | mutate | Apply an atomic batch of existing paint `operations` |
| `image_stroke` | mutate | Batch strokes on a 2D image document layer |
| `text_set` | mutate | Create or update an editable text layer |
| `part_edit` | mutate | Edit registered GLB parts (list, translate, rotate, material) |
| `cli_run` | read/mutate | Run allow-listed `arachne` Rust CLI commands with `--data-dir`, `--project`, `--json` appended; overriding those flags or supplying file arguments is rejected |
| `ui_query` | read | List semantic controls available in the current workbench (`data-flow` catalogue) |
| `ui_run` | mutate | Run a v1 UI script (`click`, `set`, `view`, `assert`, `wait`, `stroke`, `drag`, …) live in the current workbench page |

All mutations use the existing workbench write paths, so revision checks, undo/redo and receipts still apply. Existing **Follow agent** notifications are also triggered through the `x-arachne-client: arachne-cli` header, so agent edits can be located and highlighted in layer panels.

When changing provider URLs, clear the old API key or enter a new one. If you set the key through the environment, set the endpoint there as well.

## Finding material references with the CLI

Run `arachne image layers --project PROJECT --json` to find the image ID. Replace the uppercase placeholders with actual values.

```sh
arachne image users --project PROJECT --document IMAGE --json
arachne image fork --project PROJECT --document IMAGE --slot SLOT --layer LAYER --channel CHANNEL --if-revision REVISION --json
```

`users` lists matching channels and the project revision. For indirect bindings, `via` identifies the root document. Check `copies` for the document count and resolve any `blocked` reason first. Pass the slot, layer and channel from one binding and the revision from the same query to `fork`. Edit the new `document` returned by the command. If the revision changes, query again.

## Render passes and layered PSD or ORA files (development build)

Keep the workbench service running. No browser window is required. Run `arachne image layers --project PROJECT --json` to find the board and revision. Each example stands alone. Use the latest revision after each edit.

```sh
arachne image render --project PROJECT --job JOB --passes all --link --if-revision REVISION --json
arachne image render-ids --project PROJECT --job JOB --json
arachne image render --project PROJECT --job JOB --material Porcelain --color '#ff7a26' --link --if-revision REVISION --json
arachne image render --project PROJECT --job JOB --object Dorsal --material Porcelain --color '#ff7a26' --color '#22aa55' --link --if-revision REVISION --json
arachne image import-layered --project PROJECT --from poster.psd --if-revision REVISION --json
arachne image export-layered --project PROJECT --document IMAGE --output poster.ora --if-revision REVISION --json
```

Repeat `--object` and `--material` for up to 64 targets in a single EXR scan. Supply one shared `--color` or one per target, objects first and then materials. Missing, duplicate or fully hidden targets stop the whole edit. Undo once to remove the batch.

Use `--passes all` for a native multilayer EXR, or `--passes normal,depth` for just those passes. Omit `--link` to keep a snapshot. Imports create new boards. Check `warnings`. Layered copies preserve depth, groups and common blend modes. The default is sRGB. To keep the board RGB profile, add `--color-space document` to `export-layered` and check `colorSpace` in the receipt. Keep the original project and EXR. Ask before using `--replace`.

Use `--keep-placed` only with approval to share pixels beyond the board edges. Check `keptPlaced` for the number of native-size images preserved.

## Approval, pause and rollback

An approval applies to the displayed project revision. Changes made while approval is pending invalidate the operation. Only the initiating panel receives UI commands. Disconnecting stops execution. Reconnecting replays activity history only.

- **Approval**: in the default `mutations` mode, mutating tools pause on an approval card showing the tool name, risk and arguments. Approve executes the call; Reject returns the reason to the model as a tool error and lets the conversation continue. `all` also gates read-only tools; `none` skips approvals.
- **Pause / Resume / Stop**: tasks wait at step boundaries when paused. Stop aborts the in-flight model request, pending approvals and waiting UI operations.
- **Steering**: sending another message while a task is running injects it as a supplementary instruction at the next step boundary.
- **Checkpoint and rollback** — With checkpoints enabled, select a task and click **Rollback Task**. Only consecutive, verified write receipts count. Retained receipts survive restarts. The workbench refuses rollback if manual edits intervene, history is truncated or a UI script or CLI command changes the project without a verifiable single-write receipt.
- **Live events**: the panel subscribes to SSE at `/api/projects/:id/agent/events` with reconnect and `Last-Event-ID` replay. Event types include `task.created/stage`, `chat.message`, `assistant.delta`, `tool.started/finished`, `approval.requested/resolved` and `task.checkpoint/rolled_back/finished/failed/cancelled`.

## Live UI operations

`ui_run` and `ui_query` are executed by the open agent panel acting as a browser executor: the server sends an execution request over the project event stream, and the panel runs the existing UI script validator and player (`validateFlow` / `playFlow`) on the real page before posting the result back. While a script runs the panel shows "智能体正在操作界面 · Esc 中止"; pressing `Esc` or stopping the task aborts playback. The built-in agent and external CLI UI sessions share a mutex and cannot drive the interface at the same time.

The **Agent UI access** setting (`agentAccess`) also applies to the built-in panel: Disabled rejects UI tools, and Query only allows `ui_query`.

## Data and privacy

- Configuration: `<data directory>/agent-config.json`
- Task history/events: `<data directory>/agent/projects/<project id>.jsonl` (bounded and trimmed)
- Events and task records contain tool summaries, revisions and conversation text only; no API key or full local paths are stored.
- Provider requests go only to the `baseUrl` configured in settings or environment variables. The default `demo` provider makes no network requests.
- Browser executor results are accepted only from the same project's same-origin page. The server itself remains bound to `127.0.0.1` with Host/Origin checks.

## Known limitations

- The default `demo` provider is an offline read-only demo, not a general model. Configure an OpenAI-compatible endpoint for mutations and UI operations.
- The built-in agent has no code execution (Python/Shell) and cannot read arbitrary local files; use the external Rust CLI and `arachne ui` for complex scripts.
- `cli_run` is limited to allow-listed subcommands and rejects file flags such as `--from`, `--request` and `--output`; use the external CLI or structured tools for commands that need files.
- One task runs per project at a time; tasks are not shared across projects.
- Provider capabilities vary: not every OpenAI-compatible endpoint supports `tools` or streaming; unsupported requests fail explicitly.
- Task history is rebuilt from the event ring buffer (latest 512 events); older tasks are not shown in the timeline.
