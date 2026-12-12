# AI agents and the CLI

Ask an agent to read the project and state which layer and channel it may change. This example edits the R17 paint color while preserving roughness, wear and lettering.

## Install the CLI

- On Mac, move the app to Applications and run `sh install-cli.sh` from the extracted package directory.
- On Windows, run `.\Install-CLI.ps1` in PowerShell from the installation folder. Reopen your terminal.

Run `arachne --help` to check the installation. Open an [R17 copy](r17.md), save it and find its ID under 文件 → 工程详情. Replace `PROJECT_ID` and `REVISION` below with actual values. Keep the layer name in Chinese.

## Inspect before writing

Read the target layer. Match `project`, `revision` and `slots` in the response. Continue only if `editability.color.editable` is true and no write blocker is present.

```sh
arachne material inspect --project PROJECT_ID --slot Housing --layer "01 · 深海绿粉末面漆" --json
```

Replace `REVISION` in the next command with the revision just read. The `--if-revision` flag prevents stale writes.

```sh
arachne material set --project PROJECT_ID --slot Housing --layer "01 · 深海绿粉末面漆" --color "#824c32" --if-revision REVISION --json
```

## Verify and undo

Inspect `before`, `after` and `changes`. Repeat the query. Only `values.color` should have changed, with `#824c32` as the new color. Skip the write if the current value already matches.

On `conflict`, stop, reread and inspect intervening work. A `driven_channel` is controlled by another input. To revert, check history, confirm that the latest operation belongs to this task and use the current revision to undo it.

```sh
arachne --project PROJECT_ID project history --json
```

```sh
arachne --project PROJECT_ID project undo --if-revision REVISION --json
```

Undo and redo update the working copy. Review the result in the app before saving with `Ctrl / ⌘ + S`.

## Agent resources

The [operation reference](operations.json) lists arguments, preconditions, commands, checks and failure handling. The [plain-text index](llms.txt) links to Markdown for the selected version. See the [modeling CLI reference](https://github.com/AvroraCL/arachne/blob/main/docs/cli-modeling.md) for more examples.
