---
title: Acceptance checks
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

# Acceptance checks

`npm test` also checks CSL import, version changes, quote and actor mismatches, deselected and unmarked codes, grouping under one reference and protection of an existing note. For an end-to-end check, record two codes on a passage in the imported project. Export to a fresh folder and run the Grounded Vault validator there. Inspect both statements against the selected text.

Run npm test for reproducibility, input validation and script escaping. Run npm run test:browser with Python, Playwright and Chromium installed. The browser test builds temporary files, changes the codebook at the same address, checks storage isolation, selects overlapping passages and compares an export. It also checks that a repeated quote without a unique anchor remains unresolved. It opens several windows, one of them cut off from the storage events, and checks that decisions, codes and search terms of each window survive and that a conflict on one article waits for a choice. Further cases discard a draft during a conflict, fill the storage, write a snapshot of an earlier editor and add a code while another window is typing one. A removal in one window meets a change in the other, a key is held on a choice, text is typed during a redraw, and the storage is cleared with and without a notice. They check that no decision disappears and that nothing unsaved is called saved. An imported review is coded in the editor and its export passed to `scripts/bridge.mjs`, to check passages, reasons, versions, drafts and decisions along the whole way. The comparison must refuse the export of another review.

The comparison dialog must show “Beispielcodierung” for the supplied example and the project label when `comparisonLabel` is set. The browser test checks both cases on the same passages.

Before using a new corpus, have a reviewer find a saved passage in the exact source version. Check whether a second reader can explain the coding rule. Test inclusion decisions separately. Browser tests cannot settle these methodological questions.
