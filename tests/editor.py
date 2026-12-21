"""Exercise the same PRISM workspace against two project configurations."""
import json
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
DEMO = ROOT / "demo/project.json"


def build(source, target):
    subprocess.run(
        ["node", "scripts/build.mjs", str(source), str(target)],
        cwd=ROOT, check=True,
    )


def pin(page, code):
    page.locator("#pt-doc p").first.evaluate("""node => {
        const range = new Range();
        range.selectNodeContents(node);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        node.dispatchEvent(new MouseEvent('mouseup', {bubbles:true}));
    }""")
    page.locator(f'#pt-pinmenu [data-cat="{code}"]').click()


def select(page, index, start, end):
    page.locator("#pt-doc p").nth(index).evaluate("""(el,[start,end])=>{
        const w = document.createTreeWalker(el,4), r = new Range();
        let pos=0, n;
        while ((n=w.nextNode())) {
            if (pos<=start && start<pos+n.length) r.setStart(n,start-pos);
            if (pos<end && end<=pos+n.length) { r.setEnd(n,end-pos); break; }
            pos+=n.length;
        }
        getSelection().removeAllRanges();
        getSelection().addRange(r);
        el.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
    }""", [start, end])


def check_annotations(page, url):
    page.goto(url)
    select(page, 0, 4, 32)
    page.click('#pt-pinmenu [data-cat="Lesen"]')
    select(page, 0, 15, 62)
    page.click('#pt-pinmenu [data-cat="Suche"]')
    page.reload()
    overlap = page.locator('#pt-doc mark[data-annotations*=" "]').first
    overlap.wait_for()
    overlap.click()
    assert page.locator("dialog section").count() == 2
    page.keyboard.press("Escape")
    page.select_option("#pt-annotations select", "Lesen")
    mark = page.locator("#pt-doc .pt-annotation").first
    assert mark.inner_text() == page.locator("#pt-doc p").first.inner_text()[4:32]
    page.click('#pt-assess-col [data-evidence="own:Lesen:0"]')
    assert mark.evaluate("el => el === document.activeElement")
    page.keyboard.press("Enter")
    page.get_by_text("Textstelle ändern", exact=True).click()
    select(page, 1, 0, 35)
    assert mark.inner_text() == page.locator("#pt-doc p").nth(1).inner_text()[:35]
    mark.click()
    page.select_option("dialog select", "Zugang")
    page.get_by_text("Code ändern", exact=True).click()
    page.locator('[data-annotations="own:Zugang:0"]').first.click()
    page.select_option("dialog select", "Kontext")
    page.get_by_text("Zusätzlich codieren", exact=True).click()
    page.locator('#pt-doc mark[data-annotations*=" "]').first.click()
    page.locator("dialog section").filter(has=page.get_by_text("Kontext", exact=True).and_(page.locator("strong"))).locator(".pt-remove-pin").click()
    page.fill("#pt-intext", "Suche")
    page.press("#pt-intext", "Enter")
    page.wait_for_selector("#pt-doc .pt-hit")
    assert page.locator("#pt-doc .pt-annotation").count() >= 2
    page.click("#pt-record")
    with page.expect_download() as downloaded:
        page.click(".pt-trial-export")
    data = json.loads(downloaded.value.path().read_text(encoding="utf-8"))
    ev = data["review"]["decisions"]["hall"]["evidence"]["Zugang"][0]
    assert ev["anchor"]["end"] - ev["anchor"]["start"] == 35
    assert ev["reviewer"] == "demo" and ev["modified_at"] and ev["ts"]
    page.goto(url)
    page.get_by_text("Vergleichen", exact=True).click()
    assert "Beispielcodierung" in page.locator('dialog [data-ref^="machine:"]').first.inner_text()
    page.set_input_files("dialog input", downloaded.value.path())
    page.wait_for_selector('dialog [data-ref^="import:"]')
    page.select_option('dialog [aria-label="Alle Bearbeitenden"]', "import")
    assert not page.locator('dialog [data-ref^="machine:"]').count()
    page.keyboard.press("Escape")
    assert not page.locator('#pt-doc [data-annotations*="import"]').count()
    # A legacy quote with no unique text match must never select the first occurrence.
    page.evaluate("localStorage.clear()")
    page.reload()
    p = page.locator("#pt-doc p").nth(1)
    start = p.inner_text().index("die")
    select(page, 1, start, start + 3)
    page.click('#pt-pinmenu [data-cat="Lesen"]')
    page.reload()
    assert p.locator("mark.pt-annotation").inner_text() == "die"
    page.evaluate("""() => {
        const key = Object.keys(localStorage).find(k => k.includes('prisma-state'));
        const snapshot = JSON.parse(localStorage.getItem(key));
        const pin = Object.values(snapshot.drafts)[0].evidence.Lesen[0];
        delete pin.anchor;
        localStorage.setItem(key,JSON.stringify(snapshot));
    }""")
    page.reload()
    assert "nicht zugeordnet" in page.inner_text("#pt-annotations")
    assert page.locator("#pt-doc mark.pt-annotation").count() == 0
    assert page.locator(".pt-evid-row").count() == 1
    page.set_viewport_size({"width": 390, "height": 810})
    page.get_by_text("Vergleichen", exact=True).click()
    assert page.evaluate("document.querySelector('dialog').scrollWidth <= innerWidth")
    page.keyboard.press("Escape")
    print("PASS overlapping marks, navigation, editing, search, persistence and comparison")


def check(page, folder):
    demo = json.loads(DEMO.read_text(encoding="utf-8"))
    target = folder / "demo.html"
    build(DEMO, target)
    url = target.as_uri() + "?actor=agent&review=foo&reviewer=someone&verify=1"
    page.goto(url)
    page.locator(".pt-trial-ready").wait_for()
    assert page.locator("#pt-paper-title").inner_text() == demo["papers"][0]["title"]
    assert page.locator(".pt-folder-action").count() == 0
    quote = page.locator("#pt-doc p").first.inner_text()
    page.click(".pt-new-code summary")
    page.fill("#pt-code-form input", "Eigener Begriff")
    page.click("#pt-code-form button")
    pin(page, "user_1")
    pin(page, "Kontext")
    page.click("#pt-record")
    page.reload()
    with page.expect_download() as download:
        page.click(".pt-trial-export")
    data = json.loads(download.value.path().read_text(encoding="utf-8"))
    first = demo["papers"][0]
    saved = data["review"]["decisions"][first["id"]]
    assert saved["actor"] == "human"
    assert saved["evidence"]["user_1"][0]["snippet"] == quote
    assert data["sources"][0]["doi"] == first["doi"]
    assert data["codebook"]["categories"][-1]["label"] == "Eigener Begriff"
    page.click('.pt-cat-filter [data-cat="user_1"]')
    assert first["author_year"] in page.inner_text("#pt-corpus-list")
    assert demo["papers"][1]["author_year"] not in page.inner_text("#pt-corpus-list")
    for width in (320, 390, 1280):
        page.set_viewport_size({"width": width, "height": 800})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    # Change the project at the same address to exercise browser cache isolation.
    demo["comparisonLabel"] = "Lesekreis"
    other = folder / "project.json"
    other.write_text(json.dumps(demo), encoding="utf-8")
    build(other, target)
    page.goto(target.as_uri() + "?paper=hall")
    page.get_by_text("Vergleichen", exact=True).click()
    assert "Lesekreis" in page.locator('dialog [data-ref^="machine:"]').first.inner_text()
    page.keyboard.press("Escape")
    demo["id"] = "alternate"
    demo["groups"] = ["Thema", "Umfeld"]
    schema = demo["schema"]
    schema["categories"] = [c for c in schema["categories"] if c["key"] in ("Lesen", "Zugang")]
    schema["groups"] = {"object": ["Lesen"], "perspective": ["Zugang"]}
    demo["terms"] = {}
    demo.pop("comparison", None)
    other.write_text(json.dumps(demo), encoding="utf-8")
    build(other, target)
    page.goto(target.as_uri())
    page.locator("#pt-doc p").first.wait_for()
    assert "Umfeld" in page.inner_text("#pt-assess-col")
    assert "Eigener Begriff" not in page.inner_text("body")
    pin(page, "Lesen")
    pin(page, "Zugang")
    page.click("#pt-record")
    assert page.evaluate("Object.keys(localStorage).every(k => k.startsWith('slrCrafter/'))")
    print("PASS codebook change, retrieval, isolation, export and reflow")


if __name__ == "__main__":
    with TemporaryDirectory() as scratch, sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        tab = browser.new_page()
        tab.set_default_timeout(5000)
        failures = []
        tab.on("pageerror", lambda e: failures.append(str(e)))
        tab.on("request", lambda r: failures.append(r.url) if not r.url.startswith("file:") else None)
        check(tab, Path(scratch))
        tab.evaluate("localStorage.clear()")
        target = Path(scratch) / "demo.html"
        build(DEMO, target)
        check_annotations(tab, target.as_uri() + "?paper=hall")
        assert not failures, failures
        browser.close()
