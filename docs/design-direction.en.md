# Designing for the next revision

[Back to Arachne](../README.en.md) · [简体中文](design-direction.zh-CN.md)

The service cover is finished. The client wants a different paint color but likes the chip where a screwdriver caught the corner. How long that revision takes depends on which source files you still have, and on whether the tools can tell the paint from the chip.

## What you can revisit today

In the R17 enclosure project, an artist can pick out the powder coat, change its color and turn the lid under the light. An agent can find that same layer by name and inspect which channels are driven by maps. The color command reads back the saved result and reports what changed and what it checked in the rest of the paint data. An artist taking over can find the layer and undo the edit. Judging whether the wear looks convincing still takes a look at the piece. [R17 project](../examples/tide-station-r17.zip?raw=true) · [CLI revision examples](cli-modeling.md)

This handoff is where we want to spend development time. The viewport uses Three.js and closed-mesh Boolean cuts use Manifold. With a good way to cut the hole already available, the interesting question for Arachne is whether the artist can carry on painting after the cut. [Third-party components](../THIRD_PARTY.md)

## How we want to evaluate a tool

Take a real revision request. Give the same AI model the same starting asset, brief, reference images and time allowance through each interface. Ask it to adjust a lens recess, preserve a mark on the side cap and deliver a shot from a saved camera. Repeat the trials and keep failed attempts. Then run the set again with models of different capabilities to see which benefit from a given interface.

Start with the work. Measure lens placement, check the mark for stretching and ask an artist to judge the finish and framing under fixed lighting. Record elapsed time, tokens, inference and tool execution costs, retries and human interventions. Then hand the file to an artist and time the cleanup it takes to make it client-ready. That last figure matters when deciding whether a tool saves enough work to justify maintaining it.

### Three checks for one revision

Take the brief “Repaint R17 brown and keep the old damage beside the latch.” Three different checks tell us how well the work went.

| Question | What to look at |
| --- | --- |
| Which layer did the command edit? | Record the project revision, material slot, layer and color before and after. Two parts can look as if they share a finish. This record identifies the one that actually changed. |
| Did the saved edit produce the expected pixels? | Export the color and roughness channels on the same UVs at the same resolution before and after. The paint color should change, the scratches should stay in place and the roughness previews should match pixel for pixel. Matching layer names or file sizes tells us little here. |
| Can the next artist deliver it and still revise it? | Look at the exposed aluminum against the brown paint under the original lighting, then inspect the chip in the latch close-up. Reopen the file and find the layer. If a second edit requires repainting the damage or reconstructing layers, count that time as rework. |

The last check needs judgment. A darker brown might make a scratch look too strong. An artist may choose to soften it even when every value is correct. That is a fresh art decision and deserves a separate entry from the time spent fixing an edit to the wrong layer. For the same reason, count the agent’s lookups, failed commands and readback checks when comparing interfaces. Counting only the final successful write hides much of the cost these tools are meant to address. [R17 color and roughness comparison](images/r17-repaint-channels.webp) · [Latch detail](images/r17-latch.webp)

## Longer-term research

**Keep the relationships that matter to the artist.** A serial number belongs on a particular cover. A scratch runs across the stripe and lettering. The rivets keep their own metal finish. We want a project to retain relationships and constraints the artist has agreed to. This is what we mean by a *design intent representation* (DIR). If those dependencies can drive the work, changing the stripe color could update just the layers and maps that depend on it. Channel references and masks exist today. A general representation of intent and an executable dependency graph are research goals.

**Bring two revisions back together.** Suppose an artist touches up a chip on the corner while an agent, working from the same file, moves the lettering and narrows the lip. A three-way merge would compare the common starting point with both edits in terms of parts, surfaces and materials. If the lip is still identifiable, its edge could anchor a preview of the mark reprojected just where the surface changed. The hand-painted chip would survive as an editable override. Where the edits compete for the same patch, or the edge can no longer be identified, the artist should see the conflict and decide. Today, updating a GLB requires corresponding surfaces. Merging independent design revisions this way is a longer-term goal. [Current GLB update requirements](../examples/mavic-4-pro-studio/README.md)

**Learn from the corrections people actually make.** We want to study records of real sessions that show the operation, the change to the work, the time and resources spent and the artist’s correction. A recurring sequence might make a useful skill. A decal placement can belong to one asset. A family of serial numbers might share a project rule. A technique needs to work across unrelated assets before it belongs in a shared library. We would test skills on fresh work, weigh the savings against upkeep and retire ones that no longer help. If sessions repeatedly expose a missing basic operation, that is a reason to prototype it, test it and have artists review it before adding it to the tools they use.
