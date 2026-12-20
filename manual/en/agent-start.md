# Your first edit with an agent

Use the [R17 tide station](r17.html) to change one paint color. Send the following prompts separately so you can check the target before allowing the edit.

## Prepare a working copy

[Install the CLI](cli.html#s1). Open R17 and save a copy. Copy its ID from File → Project Details and replace `PROJECT_ID` below. Use an agent with terminal access on the same computer as the workbench.

## First message, inspect only

```
Inspect project PROJECT_ID using the Arachne CLI in read-only mode.
Inspect only “01 · 深海绿粉末面漆” in Housing.
Report the project name, revision, current color and whether it is directly editable.
Summarize the result. Stop if the target is missing. Make no changes.
```

Select `Housing` in Materials and search for “粉末面漆”. Toggle the eye to check the affected area and restore visibility. If the project changed, save it and request a fresh inspection.

## Second message, allow one edit

```
Change only the confirmed layer's base color to #824c32. Require the inspected revision for the write.
Keep roughness, metalness, lettering, wear, masks and node connections intact.
Skip if already correct. Stop and explain on a revision conflict or driven channel.
Read back the result. Report only actual changes and the new revision.
```

Enable [agent follow](cli.html#s10) to see project updates. For demonstrations of clicks, drags and camera moves use [teaching playback](teaching.html). Direct parameter edits do not generate pointer movements.

## Review and undo

Return to the same view. Check for a brown housing, legible markings and a similar highlight width. Compare the change list with the [read and write commands](cli.html#s2). Before undoing, [check history](cli.html#s3) to confirm the color change is still the last edit.
