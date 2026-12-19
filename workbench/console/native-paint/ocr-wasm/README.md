# Serial number recognition

The optional serial-ocr package runs [Ocrs](https://github.com/robertknight/ocrs) with RTen in a dedicated worker. Its model is separate from the application. Use the official [text-recognition.onnx](https://ocrs-models.s3-accelerate.amazonaws.com/text-recognition.onnx) identified by SHA-256 `86c145c2edb96c8caed5b1ebb8f44d706408922211451c309c625157dd6061c5`. A different model requires a deliberate update and regression check. Only local pixels from the current revision are read. The model and results are never written to a project.

Rebuild the two shipped files from this directory with the locked versions.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
cargo build --locked --release --target wasm32-unknown-unknown
wasm-bindgen --target web --no-typescript --out-dir target/pkg --out-name serial target/wasm32-unknown-unknown/release/arachne_serial_ocr.wasm
cp target/pkg/serial_bg.wasm ../../public/serial-ocr.wasm
cp target/pkg/serial.js ../../public/serial-ocr-loader.mjs
```

From workbench/console run `node --test tests/serial-ocr.test.mjs tests/extensions.test.mjs`. For a live check, enable wt-skin and serial-ocr, open the material workspace, scan M-01, import the model and click or drag around one line. A cropped character can be missing and similar glyphs can be confused. Check the source before making edits.

Set `ARACHNE_OCR_MODEL` to the local recognition model to include inference tests. The two small `tests/serial-ocr/*.gray.gz` fixtures are gzip-compressed 8-bit grayscale line crops from the M-01 Lens test sheet. The clipped crop uses Liberation Mono Regular. The tight crop uses Liberation Sans Bold. The test also erases the surviving ink to check that a fully missing letter stays missing.
