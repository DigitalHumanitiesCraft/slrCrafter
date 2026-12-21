---
title: Review design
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

# Review design

SLR stands for *Systematic Literature Review*. The name identifies the workflow that informed slrCrafter. A team can adapt individual steps with an AI agent and stop after an exploratory assessment of the literature.

## Exploratory screening

Start with a tentative question and a collection of potentially relevant publications. For each candidate, record what you read, why it seems relevant or uncertain and which passage informed your judgement. Distinguish an unavailable full text from a text that fails a criterion.

Compare a clear case with a borderline case. Decide whether to narrow the question, search for missing material, proceed with a review or stop. Keep the reasons for that choice. If you proceed, document the search and selection protocol and reassess exploratory decisions against it. The initial collection alone cannot establish coverage of the literature.

## Combining review activities

- A systematic review needs a protocol, search runs, deduplication, screening reasons, appraisal and reporting. Define how records, reports and studies relate before counting them.
- Analysis of an existing corpus can start at reading. Decide whether reviewers may add codes and how earlier passages will be revisited.
- Evidence synthesis needs an extraction unit, a comparison rule and a way to revisit supporting and conflicting evidence for each claim.

These are design options. Check [[specification]] before assuming a feature exists. A code on a passage only determines eligibility if the review protocol says so.

## Planned connections

Zotero would supply a selected collection and attachment metadata through local read access. Record which attachment and extracted text the reviewer actually read. Keep library access outside the portable page.

Grounded Vault would receive checked observations grouped by work and text version. Link each synthesis statement to its source observations and preserve conflicting findings. Before a second export, test how to protect human edits. Neither connection is implemented.
