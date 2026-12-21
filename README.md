# slrCrafter

A Promptotyping template for systematic literature reviews, exploratory screening and evidence synthesis.

**SLR** stands for *Systematic Literature Review*. You can start with a smaller question. Does the literature you have collected give you enough relevant evidence to pursue a review?

Use the German-language PRISM editor to code passages and compare annotations. The example uses two fictional texts about library access. If your question concerns access to full texts, does a passage about searching a catalogue count? Compare it with a passage about needing a library card to read an article. Use the difference to refine your criteria before screening further papers.

## Try it locally

With Node.js and npm installed, run the following in PowerShell.

```powershell
npm test
npm run demo -- "$env:TEMP/slrcrafter-example.html"
Start-Process "$env:TEMP/slrcrafter-example.html"
```

Open “Zeitschriften im Lesesaal”. Highlight the sentence about needing a library card and choose “Zugang”. Reload the page, locate your passage and open “Vergleichen” to inspect the prepared example. Export your work as JSON before clearing browser storage.

## Adapt the template

Create a private working copy for research. Give your AI agent the [project knowledge](knowledge/INDEX.md) and a small example you may share. Try this prompt.

> Ask which review decision we need to make. Show how our codebook handles one clear passage and one ambiguous passage. Keep coding separate from screening unless our protocol connects them. Build a local example and check that I can retrieve both passages after exporting the review.

Copy [the input](demo/project.json) outside the repository. Replace the project id, texts, codes, terms and comparison assignments. Build with `node scripts/build.mjs input.json output.html` using your own paths. The HTML contains the supplied material. Keep it private along with reviewer files.

[Review design](knowledge/project.md) covers systematic reviews, corpus analysis and evidence synthesis. Zotero and Grounded Vault are planned integrations. See the [current limits](knowledge/specification.md) and [browser checks](knowledge/testing.md).

## Licensing

Code is covered by the [MIT licence](LICENSE). Documentation and fictional excerpts are available under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Keep the original notice and credit the slrCrafter project. Check rights separately for material you add.
