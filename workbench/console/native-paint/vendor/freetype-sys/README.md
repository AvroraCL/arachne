# FreeType bindings and source

`src/` contains the published `freetype-sys` 0.23.0 MIT bindings and the static
zlib link. The local build uses the same FreeType 2.14.3 release as the previous
macOS renderer. It builds libpng for embedded PNG glyphs.

- [Upstream Rust bindings](https://crates.io/crates/freetype-sys/0.23.0)
- [FreeType source archive](https://download.savannah.gnu.org/releases/freetype/freetype-2.14.3.tar.xz)
- Archive SHA-256 `36bc4f1cc413335368ee656c42afca65c5a3987e8768cc28cf11ba775e785a5f`
- [libpng 1.6.59 source and checksum](https://www.libpng.org/pub/png/libpng.html)
- Archive SHA-256 `d80dd2a38a37f803cb9b6ac7b14bd6e74ddc3b654780a8380bdf93523fdb4389`

Cargo extracts the archive into its build directory using the platform tar, then
links the font engine statically. The FreeType License is in `docs/FTL.TXT` in
the archive.
