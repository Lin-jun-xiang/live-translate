Mozilla's Bergamot inference engine v0.6.0 (https://github.com/mozilla/translations, MPL-2.0), as shipped in Firefox.
Use this build, not the npm ones: they allocate memory in 128 MB chunks (about 600 MB per model), which
crashes when a pair such as zh/ja needs four models.
