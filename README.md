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

Open “Zeitschriften im Lesesaal”. Highlight the sentence about needing a library card and choose “Zugang”. Reload the page, locate your passage and choose “Jetzt zeigen” and then “Textstellen vergleichen” to inspect the prepared example. “Exportieren” asks for your name and saves your work as a file. “Datei laden” continues from it, also in another browser, or shows the export of another person for comparison. Export before clearing browser storage.

## Adapt the template

Create a private working copy for research. Give your AI agent the [project knowledge](knowledge/INDEX.md) and a small example you may share. Try this prompt.

> Ask which review decision we need to make. Show how our codebook handles one clear passage and one ambiguous passage. Keep coding separate from screening unless our protocol connects them. Build a local example and check that I can retrieve both passages after exporting the review.

Copy [the input](demo/project.json) outside the repository. Replace the project id, texts, categories, terms and comparison assignments. The [table of fields](knowledge/data.md#project-file) lists what a project file needs. Build with `node scripts/build.mjs input.json output.html` using your own paths. The HTML contains the supplied material. Keep it private along with reviewer files.

The footer of the page names Digital Humanities Craft and links to its imprint. Put your own details into `editor/shell.html` before you publish a page.

[Review design](knowledge/project.md) covers systematic reviews, corpus analysis and evidence synthesis. The [local file workflow](knowledge/specification.md#local-exchange-with-zotero-and-grounded-vault) imports Zotero CSL JSON and prepares publication notes for Grounded Vault. See the [browser checks](knowledge/testing.md).

## The Crafter family

slrCrafter belongs to the [Crafter family](https://dhcraft.org/en/fancy-research-tools/#crafter), a set of open templates for research software. Each template shares the reasoning behind earlier project decisions so that another team can see which assumptions fit its own sources.

With [Promptotyping](https://dhcraft.org/Promptotyping/), you work through an example with a coding agent, test the proposed solution on your material and record what you learn in the project knowledge base.

A passage can be relevant to your question even when the paper fails an eligibility criterion. Try such a case before deciding how coding should affect screening.

Explore the other templates in the family.

- [teiCrafter](https://github.com/DigitalHumanitiesCraft/teiCrafter) for digital scholarly editions and TEI XML annotation.
- [curationCrafter](https://github.com/DigitalHumanitiesCraft/curationCrafter) for reviewing proposed claims in a knowledge graph against their sources.

## Licensing

Code is covered by the [MIT licence](LICENSE), except for the logo of Digital Humanities Craft (`editor/dhcraft-mark.png`), which other projects may not use without permission. Replace the file, or remove it together with its uses in `scripts/build.mjs` and `editor/shell.html`. Documentation and fictional excerpts are available under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Keep the original notice and credit the slrCrafter project. Check rights separately for material you add.
