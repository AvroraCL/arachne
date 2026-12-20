# Find seam mismatches and missing characters

Use [M-01](m01.html) to distinguish two cases. A character should remain continuous where it crosses a UV split. The boundary between white paint and orange guards should stay sharp.

## Generate the inspection map

Enable the War Thunder skin exporter in [Extensions](plugins.html), open it and run the full model check. No game preset is needed. Compare `Porcelain` with `Signal`. Save the inspection map and report before making any changes.

The CLI can scan without the extension. Leave the workbench open, use the ID from File → Project Details in place of `PROJECT_ID` and choose a fresh output folder.

{{deliveryScan}}

## Read the colors

- Cyan marks UV splits within an object. Purple marks material boundaries. Both are location guides.
- Orange flags three or more consecutive pairs with an RGB channel difference above 48. Start on flat paint before inspecting letters and deliberate color breaks.
- Yellow flags high contrast with sparse sampling or a filtering risk. Check both close up and at the intended viewing distance.
- Green boxes are possible markings. Hover for the part, reading and aspect ratio. A `□` means a missing character. Check the original before filling it in.

## Compare both sides before repairing

1. Select an orange segment and locate both faces. Compare the orange and blue faces on the mesh and in UV space. Leave intentional stripe edges intact.
2. For continuous paint, generate a repair layer. Toggle the new decal to check that lettering is still sharp. Undo if necessary.
3. Scan again and compare the same segment. Limited samples, nearby markings and protected areas can prevent automatic repair. Try [painting across the seam](materials.html#s14).

## Know what still needs review

Compare `sampled` with `seamEdges` and inspect `skipped`. Checks start at 2K and sample 4K if needed. Eligible narrow faces on registered GLBs can use native 8K rows. Material borders, out-of-range UVs and separate tiles are excluded from this comparison. Review yellow risks and unsampled areas even with zero orange lines.

For unfamiliar typefaces, also enable Serial OCR. Scan again, download and import the OCR model, then select a green box or set the angle and drag around one line. Reload the model after closing the page. Check [smaller mip levels](materials.html#s22) before delivery.
