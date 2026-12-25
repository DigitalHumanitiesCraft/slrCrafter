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
updated: 2026-12-25
language: en
---

# Portable editor

The builder embeds a trusted project, styles and scripts into one HTML file. The German interface supports passage annotation, overlapping categories, own additions to the codebook, filtering, an export with the name of the reviewer, and the comparison with the exports of others. The editor holds no topic. Categories, groups, search terms and exclusion reasons come from the project file described in [[data#Project file]].

For exploratory screening, reviewers can mark the passage that informed a provisional judgement. Keep a separate record of search runs, eligibility rules and reasons for stopping or continuing. A project has one or more category groups. Try one clear case and one ambiguous case before adopting a structure. A new review must validate its own decision rules.

## Decision

An article is included when every group has an affirmed category, unclear when every group has at least a partly met one, and excluded otherwise. A sentence names the result for the open article, and a switch reverses it. An unclear article can only be included in this way. Including against the rule needs a written reason, excluding always needs an exclusion reason. When a changed category turns the result of the rule, the reversal and its written reason are removed without a notice, because they opposed the earlier result.

## Several windows

All windows of a project at the same address share one browser storage. Every save first reads what another window has stored since and keeps it. Open windows take over a change as soon as it is stored. The saved decision and the draft of an article count as one entry. When two windows have changed the same article independently, the storage keeps the version that was stored first. The other window shows both versions with the passages that differ, and the reviewer chooses. The display follows every further change. A removal counts as a version when there was work to remove, and the choice calls it removed. A held key settles only the conflict it was pressed on. If the reviewer discards a draft in a window that never held stored work on the article, that window shows what the other one has stored. Until the choice the second version exists only in its window, and the browser asks before that window closes.

The editor calls a decision saved only when the storage holds it. During a conflict and after a failed write, the message, the article list, the count of recorded articles and the assessment say that it is not saved. Saving is repeated with the next change or with the save button. When another article is stored during a conflict, the message names both.

A change from another window can redraw the list and the assessment. Text being typed, the cursor and the focus stay where they are.

When the browser storage is cleared, an open window keeps its work and says that it is no longer saved. It stores the work again with the next change or with the save button, not on its own, because the storage may have been cleared on purpose. Added categories are the exception. An open window puts them back at once, because a new window could otherwise give their keys to other categories, and this window could then save nothing until a reload. One limit is known. When several windows are open after the clearing and one of them removes work on purpose, the next save of a window that still holds this work brings it back without a question. Snapshots of one storage carry the same mark in the field `shared`, which tells a cleared storage from a removal.

The key of an added category is its place in the codebook, so categories stored by another window come first. A category that cannot be stored is not created, because another window could give its key to a different one. The message names the storage, and the same name is accepted once there is space. The same label is accepted once across all groups.

A window that still runs an editor from before this rule writes its whole state without reading. The current editor recognises such a snapshot by the missing field `shared`, puts back the work it lacks and asks the reviewer to close the earlier window. This needs one open window with the current editor. A removal stored by the current editor counts. An earlier window can still bring back a removed draft, and it can store another category under a key already in use. In that case the current window stops saving and asks for an export and a reload.

## Export and own file

The export of the standalone page asks for a name, keeps it in the browser and writes it into the field `name` and the name of the file. Nobody checks the name, so it is a label and no authentication.

One control opens every export, and the page asks each time whether it is the own work, because a person can write a name in two ways. It names the own name when the file carries another. The question and the export stay open when another window changes the article.

Continuing from the own file takes over decisions, drafts and added categories for articles in the same version. An article assessed only here stays. The same judgement made on both sides is no conflict, even at different times. Where both sides hold different work the reviewer chooses. The choice names a saved decision that lies under a draft, and until then the browser keeps its version and the page calls the one of the file not saved. Added categories are matched by label within their group. A file with a category that cannot exist in the project loads nothing, and the message names the category. This also holds for a label that exists here in another group, for which there is no way around yet. Articles whose text is a different one here are counted in the message. Search terms are not part of the export. Nothing is loaded while a conflict is open or the browser cannot store.

A file over 20 MB, with more than 500 categories or with more than 1000 passages for one category is refused. The message then says that the file holds no assessment of this project, although the size is the reason.

## Comparison

Assessments of others come from the project file or from an export the person opens. The file must belong to the same project, and only articles in the same version count. Only saved decisions are shown, so an assessment is saved before it is exported for a comparison. Each person has a column beside the own answers. A category the other person did not have is shown as a dash and is no answer.

Columns, passages and decisions of others, and machine assignments, stay hidden until the own assessment is saved or the reviewer asks for them. This protects against accidental influence and is no access control, because the data are in the page. A loaded file stays in memory and is gone after a reload. A second file under the same name replaces the first.

## Local exchange with Zotero and Grounded Vault

Export the selected Zotero records as CSL JSON to `references.json`. Use a private working folder. Copy `demo/project.json` there as `config.json`, choose a fresh project id, set the review title and adapt the codebook. The importer takes the vocabulary and terms from this configuration and ignores earlier papers, reviews and comparison assignments. It also drops `excerpts`, which has to be set again in `project.json` where a text consists of separate passages.

For each selected text version, add an entry to `selections.json`. Replace the fictional identifiers and text below. Match `reference` to the CSL id. Record the library, item key, attachment key and a specific version description. Use the exact plain text read, with a blank line between paragraphs. Prepare the text locally. No library connection, PDF extraction or upload takes place.

```json
[{"reference":1,"library":"example","item":"book","attachment":"scan","version":"excerpt","text":"Catalogue\n\nLibrary card"}]
```

Run the following commands from the software checkout, substituting private paths for all input and output files.

```sh
node scripts/bridge.mjs import config.json references.json selections.json project.json
node scripts/build.mjs project.json review.html
```

Open the HTML locally, record a decision with a passage and export the reviewer JSON as `review.json`. Keep the original inputs. Even a metadata correction changes the text binding. The article is then open again, and its earlier decision stays in the browser and in every export. The exchange leaves it out, names it and lists it in `superseded`. A second import of the same inputs preserves the paper identities and lets the same project use its existing local records at the same address.

```sh
node scripts/bridge.mjs export config.json references.json selections.json bundle review.json
```

Only committed human decisions enter the exchange, and at least one needs anchored paper evidence. Drafts and comparison assignments stay outside it. Check the actor, recording conditions and permission to transfer these materials separately. The portable reviewer key is the same for everybody. The bundle carries the name given at the export, which nobody checks.

The exporter checks the source version, the quote and its immediate context against the supplied text. PRISM counts UTF-16 units with adjacent paragraph texts joined. A line break inside a paragraph counts as a space. Each quotation must fit inside one paragraph. The page shows the text unchanged, so signs such as asterisks are part of a quotation. A quotation with `<` before a letter, `[[` or `{{` is refused, because it would act as markup in the vault. The message names the article and the quotation. The exporter does not search for alternative occurrences, and a single mismatched anchor stops the whole export. A passage across two paragraphs stored by an editor before 25 December 2026 has this effect and has to be marked again. It verifies an excerpt only against that excerpt.

The destination of both commands must be new. The import writes one file. The folder of the export holds in `references/` the CSL record of every article with a passage or an entry in `unmarked`, one grounded note per cited reference and checked version in `20_distillates/publications/` and a private `observations.json` linking the codes, offsets, identifiers and SHA-256 digests to the statement IDs. Each observation has a `level`, with 2 for an affirmed code, 1 for a partial code and 0 for a passage whose code is not affirmed. The list `unmarked` holds affirmed or partial codes without a passage. A code missing from both lists was not chosen in the exported decisions. The reasons for an exclusion or a departure from the rule remain in the reviewer file, and an excluded article without passage and category does not occur in the bundle. Treat these notes as records of coding. Write scholarly interpretations separately. Before importing into a vault, reconcile existing references and edited notes, then validate the receiving vault. Keep the observations file outside any public output.

The portable page works offline. Export before replacing a page or changing browser profiles.
