"""Regenerate the optional fast UI faces with fonttools 4.57.0 and brotli 1.2.0.
Does not change artwork fonts or replace the full Sarasa UI SC files.
"""
from pathlib import Path
from fontTools import subset
from fontTools.ttLib import TTFont

root = Path(__file__).resolve().parents[1]
public = root / "public"
folder = public / "fonts" / "sarasa-ui-sc"
points = set(range(0x20, 0x100))
# Include common Chinese names as well as strings embedded in the interface.
for row in range(0xB0, 0xD8):
    for cell in range(0xA1, 0xFF):
        points.update(map(ord, bytes([row, cell]).decode("gb2312", errors="ignore")))
# Anatomical names are frequent in imported rigs, including names outside level one.
points.update(map(ord, "颅颈锁骨肩胛肱肘桡尺腕掌指趾髋胯髂股膝胫腓踝跖躯干脊椎胸腰腹肋臀骶颌颊颧眉睑眸唇舌腱肢"))
for base, patterns in [(public, ["*.css", "*.html", "*.mjs"]), (root / "native-paint", ["*.json", "uv-selection-wasm/src/**/*.rs"])]:
    for pattern in patterns:
        for path in base.glob(pattern):
            points.update(map(ord, path.read_text(encoding="utf8")))

for weight in ["Regular", "SemiBold"]:
    font = TTFont(folder / f"SarasaUiSC-{weight}.woff2", recalcTimestamp=False)
    options = subset.Options()
    options.layout_features = ["*"]
    options.name_IDs = ["*"]
    options.name_languages = ["*"]
    builder = subset.Subsetter(options=options)
    builder.populate(unicodes=points)
    builder.subset(font)
    for item in font["name"].names:
        if item.nameID in (1, 3, 4, 6, 16):
            label = {1: "Arachne UI", 16: "Arachne UI", 6: f"ArachneUI-{weight}"}.get(item.nameID, f"Arachne UI {weight}")
            item.string = label.encode(item.getEncoding())
    font.save(folder / f"ArachneUI-{weight}.woff2")
