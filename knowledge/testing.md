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
updated: 2026-12-21
language: en
---

# Acceptance checks

`npm test` also checks CSL import, version changes, quote and actor mismatches, grouping under one reference and protection of an existing note. For an end-to-end check, record two codes on a passage in the imported project. Export to a fresh folder and run the Grounded Vault validator there. Inspect both statements against the selected text.

Run npm test for reproducibility, input validation and script escaping. Run npm run test:browser with Python, Playwright and Chromium installed. The browser test builds temporary files, changes the codebook at the same address, checks storage isolation, selects overlapping passages and compares an export. It also checks that a repeated quote without a unique anchor remains unresolved.

The comparison dialog must show “Beispielcodierung” for the supplied example and the project label when `comparisonLabel` is set. The browser test checks both cases on the same passages.

Before using a new corpus, have a reviewer find a saved passage in the exact source version. Check whether a second reader can explain the coding rule. Test inclusion decisions separately. Browser tests cannot settle these methodological questions.
