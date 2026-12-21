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

Run npm test for reproducibility, input validation and script escaping. Run npm run test:browser with Python, Playwright and Chromium installed. The browser test builds temporary files, changes the codebook at the same address, checks storage isolation, selects overlapping passages and compares an export. It also checks that a repeated quote without a unique anchor remains unresolved.

Before using a new corpus, have a reviewer find a saved passage in the exact source version. Check whether a second reader can explain the coding rule. Test inclusion decisions separately. Browser tests cannot settle these methodological questions.
