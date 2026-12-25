---
title: Journal
project:
  name: slrCrafter
  repository: https://github.com/DigitalHumanitiesCraft/slrCrafter
method:
  name: Promptotyping
  url: https://dhcraft.org/Promptotyping/
status: active
created: 2026-12-21
updated: 2026-12-25
language: en
---

# Journal

## Open

Which review task should a new project support first? Record an example and a counterexample before changing the editor.

## Entries

### 2026-12-25 Current editor

- Changed: the editor and its scripts hold no topic, and a project can have any number of groups. An export carries the name of the reviewer, and the own work can be continued from it. Assessments of others stand in one table beside the own answers. Project texts are shown unchanged, and the build names the rule a file breaks. [[specification]] and [[data]] describe the behaviour.
- Note: a passage marked before in a text with Markdown signs may have to be marked again.
- Changed: the tests run on `tests/example.json`. The library texts stay the example for reading.
- Evidence: `npm test` and `tests/editor.py` pass.

### 2026-12-23 Documentation checked against the code

- Found: [[testing]] described `npm test` in two places. The other statements on commands, files and behaviour agree with the code.
- Changed: one description of `npm test`.
- Evidence: `npm test` passes.

### 2026-12-23 Checks along the whole export

- Trigger: an audit planted faults in the editor and the bridge that no test noticed.
- Checked: the removed passage, the article of a passage, the chosen reason, drafts and versions in the export, the review of a compared file, and decision and reviewer in the evidence export. Each fault makes `tests/editor.py` fail when planted alone.
- Found: two reviews at one address do not share decisions, since the storage key contains the project id. A check covers this now. Two reviews with the same id would share them.

### 2026-12-23 Held key and wording of a removal

- Trigger: remarks of the review that passed the entry below.
- Found: a held Enter key settled the next conflict unread, because the focus moves to it after a choice. The banner read as if the article had been removed.
- Changed: a repeated key event decides nothing, and the banner names the assessment.
- Open: work removed on purpose after the storage was cleared can come back from another open window. [[specification#Several windows]] states this limit.
- Evidence: the cases for the held key and the removal in `tests/editor.py` fail on the earlier editor and pass on this one.

### 2026-12-23 Removals and typed text across windows

- Trigger: a second independent review of the behaviour for several windows.
- Found: a removed passage or draft came back without a question when the other window still showed it and changed the article. A redraw caused by another window put the cursor at the start of the field being typed in. A refused code name stayed blocked after space was free. The focus was lost after a choice. After the storage was cleared, a window went on saying that its work was saved, and a new window could make it drop that work.
- Changed: [[specification#Several windows]] describes the choice between removed and changed, the kept text and the cleared storage.
- Decided: work is not put back unasked after the storage was cleared, since a person may have wanted that.
- Evidence: the new cases in `tests/editor.py` fail on the earlier editor and pass on this one.

### 2026-12-23 Conflicts and failed saves after a review

- Trigger: an independent review of the two corrections below.
- Found: discarding a draft and then choosing the own version removed both versions. The editor called a decision saved while it waited for a choice or after a failed write. A code that could not be stored kept a key that another window could assign to a different code. A window with an earlier editor still removed decisions, and a code without a coding did not reach open windows. The exchange listed a decision without passages but not its reference.
- Changed: [[specification#Several windows]] and [[specification#Local exchange with Zotero and Grounded Vault]] describe the behaviour now.
- Decided: a code is refused when the storage is full or blocked. Before, it was available for the session.
- Evidence: the new cases in `tests/editor.py` and `tests/bridge.mjs` fail on the earlier state and pass on this one.

### 2026-12-23 Deselected and unmarked codes in the exchange

- Trigger: an evaluation deselected a code after marking a passage and exported the decision to Grounded Vault.
- Found: the bridge reported every attached passage as coded. An affirmed code without a passage was left out without notice, and a line break inside a paragraph made a correct quotation fail.
- Changed: each observation now has the level of its code, and codes without a passage stand in a list of their own. [[specification#Local exchange with Zotero and Grounded Vault]] explains the fields.
- Evidence: the new assertions in `tests/bridge.mjs` fail on the earlier bridge and pass on this one.

### 2026-12-23 Codings from a second window

- Trigger: an evaluation saved one article in each of two windows. After a reload only the second one was there.
- Found: every save wrote the complete state of its window over the shared browser storage. Added codes had the same fault, and because their key is their place in the list, a passage coded in one window could appear under the code of the other. Search terms were read again before each write and were not affected.
- Changed: `saveLocal` in `editor/prisma.js` and `addCode` in `editor/portable.js` take over what another window has stored before they write. [[specification#Several windows]] describes the behaviour.
- Evidence: the new case in `tests/editor.py` fails on the earlier editor and passes on this one.

### 2026-12-21 Local reference and evidence exchange

Added file exchange for Zotero CSL records, selected texts and anchored human decisions. A browser session on fictional input produced a staging bundle that the Grounded Vault validator at `f03e1c0` accepted with a warning about the absent chapter. Version and quote mismatches, unsupported actors and replacement of an existing destination fail the automated checks. The workflow in [[specification]] leaves integration into an existing vault to its editors.

### 2026-12-21 Provenance of comparison assignments

The portable editor reads an optional comparison label from the project. The browser check confirmed both the default and a custom label. The build checks passed. [[data]] describes how to check corpus-specific glyph interpretations before coding.

### 2026-12-21 Retain the name slrCrafter

The name reflects the systematic literature review workflow. A team may use exploratory screening to decide whether a full review is worthwhile. See [[project]] for the distinction between provisional judgements and formal selection.

### 2026-12-21 Independent template

The portable PRISM editor and its checks start with fictional library texts. The template excludes research records, deployment automation and the development repository's history. See [[project]] for proposed integrations.
