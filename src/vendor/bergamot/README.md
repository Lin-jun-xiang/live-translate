Mozilla's Bergamot inference engine v0.6.0 (https://github.com/mozilla/translations, commit 69c16b7, MPL-2.0),
as shipped in Firefox, with changes that cut its memory from about 300 to 110 MB per model without changing any translation:

- `low-memory.patch`: the model is unpacked straight into its final place instead of through two extra copies, and
  embeddings stay in 8 bits until a word is looked up.
- `bergamot-translator.js` is Mozilla's file with three edits marked "live-translate": `globalThis`, the ES export and the
  address in `ASM_CONSTS`, which must match the one in the `bergamot-translator.js` of the build.

To rebuild on Linux: check out that commit, apply the patch, run `inference/scripts/build-wasm.py`, copy the .wasm.
Do not use the npm builds: they allocate memory in 128 MB chunks (about 600 MB per model).
