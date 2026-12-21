---
title: Evidence and project inputs
project:
  name: slrCrafter
  repository: https://github.com/DigitalHumanitiesCraft/slrCrafter
method:
  name: Promptotyping
  url: https://dhcraft.org/Promptotyping/
status: complete
created: 2026-12-21
updated: 2026-12-21
language: en
---

# Evidence and project inputs

The fictional library example distinguishes reading and searching from access and context. A reader can search a catalogue without permission to open a text. Code the search separately from the access condition.

Give each project a distinct id. Each paper needs a unique id, a work_id for the publication and a version_id for the text used. Keep the original text stable while coding. A changed text requires a new version and a check of existing anchors.

Each category key belongs to exactly one group. The object and perspective arrays refer to keys. The comparison map refers to paper ids and category keys. Its zero-based paragraph indices count paragraphs separated by a blank line. Rebuild or remove the map when replacing texts.

Use the optional project field `comparisonLabel` to identify who prepared the comparison assignments. The example uses the default label “Beispielcodierung”. A label describes the source claimed by the project. Keep the underlying record of how the assignments were made.

Check the reading layer against the source before coding. The editor interprets some Docling glyph numbers as symbols. For instance, a literal `/C15` in a catalogue identifier may appear as a bullet. If the source uses those sequences literally, adapt `decodeConverterGlyphs` in `editor/prisma.js` and verify the displayed passage and its exported anchor before starting the review.

For real data, document provenance, rights and the selected text version privately. Keep the actual input, generated HTML and reviewer exports outside the public repository. All input fields can be embedded in the page.
