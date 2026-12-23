---
title: Portable editor
project:
  name: slrCrafter
  repository: https://github.com/DigitalHumanitiesCraft/slrCrafter
method:
  name: Promptotyping
  url: https://dhcraft.org/Promptotyping/
status: complete
created: 2026-12-21
updated: 2026-12-23
language: en
---

# Portable editor

The builder embeds a trusted project, styles and scripts into one HTML file. The German interface supports passage annotation, overlapping codes, local additions to the codebook, filtering, JSON export and read-only comparison. The example comparison was prepared by hand.

For exploratory screening, reviewers can mark the passage that informed a provisional judgement. Keep a separate record of search runs, eligibility rules and reasons for stopping or continuing. The portable example demonstrates coding and comparison only.

The supplied configuration requires two nonempty groups. Try one clear case and one ambiguous case before adopting that structure. The shared PRISM source retains legacy FemPrompt schema identifiers, default terms and fixed spreadsheet columns for other modes. Use the portable JSON path tested here. A new review must validate its own decision rules.

## Several windows

All windows of a project at the same address share one browser storage. Every save first reads what another window has stored since and keeps it. Open windows take over a change as soon as it is stored. The saved decision and the draft of an article count as one entry. When two windows have changed the same article independently, the storage keeps the version that was stored first. The other window shows both versions with the passages that differ, and the reviewer chooses. The display follows every further change. A version without any coding cannot be chosen, so discarding the own draft takes over the other version. Until the choice the second version exists only in its window, and the browser asks before that window closes.

The editor calls a decision saved only when the storage holds it. During a conflict and after a failed write, the message, the article list, the count of recorded articles and the assessment say that it is not saved. Saving is repeated with the next change or with the save button. When another article is stored during a conflict, the message names both.

The key of an added code is its place in the codebook, so codes stored by another window come first. A code that cannot be stored is not created, because another window could give its key to a different code. The same label is accepted once across both groups.

A window that still runs an editor from before this rule writes its whole state without reading. The current editor recognises such a snapshot by the missing field `shared`, puts back the work it lacks and asks the reviewer to close the earlier window. This needs one open window with the current editor. A removal stored by the current editor counts.

## Local exchange with Zotero and Grounded Vault

Export the selected Zotero records as CSL JSON to `references.json`. Use a private working folder. Copy `demo/project.json` there as `config.json`, choose a fresh project id, set the review title and adapt the codebook. The importer takes the vocabulary and terms from this configuration and ignores earlier papers and comparison assignments.

For each selected text version, add an entry to `selections.json`. Replace the fictional identifiers and text below. Match `reference` to the CSL id. Record the library, item key, attachment key and a specific version description. Use the exact plain text read, with a blank line between paragraphs. Prepare the text locally. No library connection, PDF extraction or upload takes place.

```json
[{"reference":1,"library":"example","item":"book","attachment":"scan","version":"excerpt","text":"Catalogue\n\nLibrary card"}]
```

Run the following commands from the software checkout, substituting private paths for all input and output files.

```sh
node scripts/bridge.mjs import config.json references.json selections.json project.json
node scripts/build.mjs project.json review.html
```

Open the HTML locally, record a decision with a passage and export the reviewer JSON as `review.json`. Keep the original inputs. Even a metadata correction changes the text binding. A second import of the same inputs preserves the paper identities and lets the same project use its existing local records at the same address.

```sh
node scripts/bridge.mjs export config.json references.json selections.json bundle review.json
```

Only committed human decisions enter the exchange, and at least one needs anchored paper evidence. Drafts and comparison assignments stay outside it. Check the actor, recording conditions and permission to transfer these materials separately. The portable reviewer key alone cannot authenticate a person.

The exporter checks the source version, the quote and its immediate context against the supplied text. PRISM counts UTF-16 units with adjacent paragraph texts joined. A line break inside a paragraph counts as a space. Each quotation must fit inside one paragraph. Avoid Markdown, converted glyphs and front matter. The exporter rejects mismatched anchors and does not search for alternative occurrences. It verifies an excerpt only against that excerpt.

The destination must be new. It holds in `references/` the CSL record of every article with a passage or an entry in `unmarked`, one grounded note per cited reference and checked version in `20_distillates/publications/` and a private `observations.json` linking the codes, offsets, identifiers and SHA-256 digests to the statement IDs. Each observation has a `level`, with 2 for an affirmed code, 1 for a partial code and 0 for a passage whose code is not affirmed. The list `unmarked` holds affirmed or partial codes without a passage. A code missing from both lists was not chosen in the exported decisions. Treat these notes as records of coding. Write scholarly interpretations separately. Before importing into a vault, reconcile existing references and edited notes, then validate the receiving vault. Keep the observations file outside any public output.

The portable page works offline. Export before replacing a page or changing browser profiles.
