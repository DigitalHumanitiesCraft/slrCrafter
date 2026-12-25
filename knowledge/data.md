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
updated: 2026-12-25
language: en
---

# Evidence and project inputs

The fictional library example distinguishes reading and searching from access and context. A reader can search a catalogue without permission to open a text. Code the search separately from the access condition.

Give each project a distinct id. Each paper needs a unique id, a work_id for the publication and a version_id for the text used. Keep the original text stable while coding. A changed text requires a new version and a check of existing anchors.

Each category key belongs to exactly one group. The object and perspective arrays refer to keys. The comparison map refers to paper ids and category keys. Its zero-based paragraph indices count paragraphs separated by a blank line. Rebuild or remove the map when replacing texts.

Use the optional project field `comparisonLabel` to identify who prepared the comparison assignments. A label describes the source claimed by the project. Keep the underlying record of how the assignments were made.

The page shows each text as it stands in the project file, Markdown included, so that a quotation is the wording of the source. Remove markup before the import.

For real data, document provenance, rights and the selected text version privately. Keep the actual input, generated HTML and reviewer exports outside the public repository. All input fields can be embedded in the page.

## Project file

An ID begins with a letter or digit and continues with letters, digits, hyphens and underscores. `scripts/build.mjs` refuses a file that breaks a rule of the table and names the rule. Keys of category groups are not plain numbers, because JavaScript would reorder them, and each category label occurs once. The build does not check `definition`, `examples_negative`, `exclusion_reason_labels`, `formal_exclusion_reasons`, `comparisonLabel`, `excerpts` and `versions`, and it ignores unknown fields at the top level. An `examples_negative` that is no list is not shown.

| Field | Required | Content |
|---|---|---|
| `id`, `title` | yes | ID and displayed name of the project |
| `groups` | yes | label of each category group, in the order of `schema.groups` |
| `schema.groups` | yes | for each group the keys of its categories, at least one, each key in one group |
| `schema.categories` | yes | `key`, `label` and `color` as six-digit hex value. `definition` and the list `examples_negative` are optional and shown while choosing. Keys beginning with `user_` are reserved for categories added in a browser |
| `schema.exclusion_reasons` | yes | keys of the reasons, at least one, because an exclusion needs a reason |
| `schema.exclusion_reason_labels` | no | displayed name per reason |
| `schema.formal_exclusion_reasons` | no | reasons that concern the record and not its content |
| `papers` | yes | `id`, `title`, `text`, `work_id` and `version_id`, optionally `authors`, `author_year`, `year`, `doi`, `version_type` and `licence`. The footer names the licence of the texts only when `licence` is `https://creativecommons.org/licenses/by/4.0/` for every article. Any other field is refused. A blank line separates paragraphs and a line break counts as a space. Every other sign is shown as it stands, Markdown included |
| `versions` | no | list of version types, each with `key` and `label_de`, which gives the displayed name of a `version_type` |
| `terms` | no | list of search terms per category key of the project |
| `reviews` | no | assessments of other people, each with a `label` and per article a `decision`, `categories` with levels 0 to 2, an optional `reason` and in `evidence` quotations that stand within one paragraph of the text. Each label occurs once |
| `comparison`, `comparisonLabel` | no | machine assignments as indices of paragraphs, counted from 0, per article and category, and their name |
| `excerpts` | no | true where a text consists of separate passages, so that the page marks the omissions |
