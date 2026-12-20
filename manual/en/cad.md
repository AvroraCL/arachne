# Export a washer as STEP or IGES

Start with a washer 30 mm across and 4 mm thick. Change the bore from 10 to 12 mm while preserving the original part and rotation. Use STEP for solids and assemblies, IGES for surfaces and [GLB](delivery.html) for appearance.

## Set up CAD Bridge

Use workbench and [CLI](cli.html#s1) version 0.4.0 or later. Extract [CAD Bridge](https://github.com/AvroraCL/arachne/releases/download/v0.4.0/Arachne-0.4.0-CAD-Bridge.zip) and open a terminal there. The installer uses Open CASCADE through CadQuery OCP. It needs Python 3.11–3.13 and binary wheels for your platform.

The example uses Python 3.12. On Windows replace `python3.12` with `py -3.12` on the first line. Keep the workbench running.

```sh
python3.12 install_runtime.py cad-bridge.arcplugin
arachne plugin install cad-bridge.arcplugin
```

Review native execution, part access and file output in [Extensions](plugins.html#s3). Approve and enable the extension. Run the installer again for a replacement package.

## Export an existing parametric project

Open CAD Bridge in the 3D viewport sidebar. Run the part and dimension check, then select CAD export, pick a format and run it. Preview only checks eligibility. Export stops on unsupported parts by default. If you choose to skip them, review the omissions.

Supported shapes include parametric boxes, circular cylinders and rings, with selected fillets and Boolean operations. Return to the parametric source for meshes without parameters, distorted circles, sculpting or subdivision. Preflight lists base dimensions. Measure the final Boolean result separately.

## Reproduce the part in an empty directory

Save the following as `parts.json` in a new directory. The dimensions are width, height and depth in meters. The bore runs along local Y. `radius` is the inner radius.

```json
[{"name":"Washer","shape":"ring","size":[0.030,0.004,0.030],"radius":0.005,
  "position":[0.023,0.034,-0.018],"rotation":[23,37,69]}]
```

```sh
arachne project create --file design.json --name Issue15
arachne part add --file design.json --from parts.json
arachne project save --file design.json --output original.arcd
arachne part resize --archive original.arcd --name Washer --radius 0.006 --output adjusted.arcd
arachne project open adjusted.arcd --json
```

Use this resize step for standalone parametric parts with unchanged topology, no animation and no modeling stack. Create `iges.json` containing `{"format":"IGES"}`. Replace `ID` below with the project ID returned by the last command.

```sh
arachne plugin run cad-bridge.check --project ID --json
arachne plugin run cad-bridge.export --project ID --output Washer.step
arachne plugin run cad-bridge.export --project ID --from iges.json --output Washer.iges
```

## Measure the result

Open the STEP and measure the circular edge of the bore. A radius of 0.006 m gives a diameter of 12 mm. Verify the outer diameter of 30 mm and face spacing of 4 mm. The part is rotated, so a world-aligned bounding box gives different values. Check the bore surface in the IGES file.
