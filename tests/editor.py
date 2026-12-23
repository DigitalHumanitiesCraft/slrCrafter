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


def add_code(page, label):
    page.click(".pt-new-code summary")
    page.fill("#pt-code-form input", label)
    page.click("#pt-code-form button")


def stored(page):
    return page.evaluate("""() => {
        const read = part => JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => k.includes(part))));
        const {reviewers, drafts} = read('prisma-state') || {reviewers: {}, drafts: {}};
        return {decisions: reviewers.demo || {}, drafts, codes: read('/codes'), terms: read('search-terms')};
    }""")


FILL = """() => { let text = 'x'.repeat(1 << 20), n = 0;
    while (text) try { localStorage.setItem('fill' + n++, text); }
        catch { text = text.slice(0, text.length >> 1); } }"""
FREE = """() => Object.keys(localStorage).filter(key => key.startsWith('fill'))
    .forEach(key => localStorage.removeItem(key))"""


def windows(browser, url, *papers):
    """A listening window and one that hears of no change, both on the given articles."""
    context = browser.new_context()
    context.set_default_timeout(5000)
    pages = [context.new_page() for _ in papers]
    pages[-1].add_init_script("addEventListener('storage', e => e.stopImmediatePropagation(), true)")
    for page, paper in zip(pages, papers):
        page.on("dialog", lambda dialog: dialog.accept())
        page.goto(url + "?paper=" + paper)
        page.locator("#pt-doc p").first.wait_for()
    return pages


def mark(page, code, start):
    select(page, 1, start, start + 8)
    page.click(f'#pt-pinmenu [data-cat="{code}"]')


def recorded(page):
    return page.inner_text('.pt-nav [data-status="erfasst"]')


def demo_case():
    demo = json.loads(DEMO.read_text(encoding="utf-8"))
    groups = demo["schema"]["groups"]
    return [paper["id"] for paper in demo["papers"][:2]], groups["object"][0], groups["perspective"][0]


def check_conflict_keeps_one(browser, url):
    """The banner shows what the choice will write, and no choice removes both versions."""
    (one, _), a_code, b_code = demo_case()
    first, deaf = windows(browser, url, one, one)
    mark(first, a_code, 0)
    mark(first, b_code, 0)
    first.click("#pt-record")
    decision = stored(first)["decisions"][one]
    mark(deaf, a_code, 20)
    deaf.locator(".pt-conflict").wait_for()
    mark(deaf, b_code, 40)
    later = deaf.locator("#pt-doc p").nth(1).inner_text()[40:48].strip()
    assert "„" + later + "“" in deaf.inner_text('[data-window="mine"]')
    deaf.click("#pt-discard")
    if deaf.locator('[data-window="mine"]').count():
        deaf.click('[data-window="mine"]')
    assert stored(deaf)["decisions"].get(one) == decision
    assert deaf.locator(".pt-conflict").count() == 0
    assert "1" in recorded(deaf)
    first.context.close()


def check_conflict_is_not_saved(browser, url):
    """While a version waits for a choice, nothing in its window calls it saved."""
    (one, two), a_code, b_code = demo_case()
    first, deaf = windows(browser, url, one, one)
    for start, code in enumerate((a_code, b_code)):
        mark(deaf, code, start)
    first.reload()
    mark(first, a_code, 20)
    first.click("#pt-record")
    deaf.click("#pt-record")
    status = deaf.locator("#pt-save-status")
    assert "Nicht gespeichert" in status.inner_text()
    assert "0" in recorded(deaf)
    # A decision on another article is stored meanwhile, and the message says both.
    deaf.click('.pt-nav-item[data-i="1"]')
    for code in (a_code, b_code):
        mark(deaf, code, 0)
    deaf.click("#pt-record")
    assert set(stored(deaf)["decisions"]) == {one, two}
    assert "im Browser gespeichert" in status.inner_text()
    assert "Nicht gespeichert" in status.inner_text()
    assert "1" in recorded(deaf)
    deaf.click('.pt-nav-item[data-i="0"]')
    assert "nicht gespeichert" in deaf.inner_text("#pt-provenance")
    assert deaf.locator(".pt-save-mark.is-saved").count() == 0
    assert "Gespeichert, keine" not in deaf.get_attribute("#pt-record", "title")
    deaf.keyboard.press("Control+s")
    assert deaf.evaluate("document.activeElement.dataset.window") == "mine"
    deaf.click('[data-window="mine"]')
    assert "2" in recorded(deaf)
    assert deaf.locator(".pt-save-mark.is-saved").count() == 1
    # The message of an earlier save does not stay beside a new conflict.
    first.goto(url + "?paper=" + one)
    mark(first, b_code, 60)
    mark(deaf, b_code, 50)
    assert status.inner_text().startswith("Nicht gespeichert")
    first.context.close()


def check_removal(browser, url):
    """A removal in one window and a change in the other wait for the reviewer, in both directions."""
    (one, _), a_code, b_code = demo_case()
    for remove, keep in ((".pt-evid-x", "mine"), ("#pt-discard", "other")):
        for remover in ("first", "deaf"):
            first, deaf = windows(browser, url, one, one)
            mark(first, a_code, 0)
            deaf.reload()
            deaf.locator("#pt-doc p").first.wait_for()
            if remover == "first":
                first.click(remove)
                mark(deaf, b_code, 20)
            else:
                mark(first, b_code, 20)
                deaf.click(remove)
            assert "Bewertung entfernt" in deaf.inner_text(".pt-conflict")
            assert "hat die Bewertung zu „" in deaf.inner_text(".pt-conflict")
            deaf.click(f'[data-window="{keep}"]')
            kept = (keep == "mine") == (remover == "deaf")
            assert bool(stored(deaf)["drafts"].get("demo:" + one, {}).get("evidence")) != kept
            assert deaf.locator(".pt-conflict").count() == 0
            assert deaf.evaluate("document.activeElement !== document.body")
            first.context.close()


def check_held_key(browser, url):
    """A held Enter key settles one conflict, never the next one unread."""
    (one, _), a_code, b_code = demo_case()
    first, deaf = windows(browser, url, one, one)
    # The second window changes both articles before it can store or read anything.
    for page, start in ((deaf, 20), (first, 0)):
        if page is deaf:
            page.evaluate(FILL)
        for number in (0, 1):
            page.click(f'.pt-nav-item[data-i="{number}"]')
            mark(page, a_code, start)
        if page is deaf:
            page.evaluate(FREE)
    mark(deaf, b_code, 40)
    theirs = stored(deaf)["drafts"]
    banners = deaf.locator(".pt-conflict")
    assert banners.count() == 2
    deaf.locator('[data-window="mine"]').first.focus()
    for _ in range(4):
        deaf.keyboard.down("Enter")
        deaf.wait_for_timeout(50)
    deaf.keyboard.up("Enter")
    assert banners.count() == 1
    now = stored(deaf)["drafts"]
    assert sum(now[key] == theirs[key] for key in theirs) == 1
    deaf.keyboard.press("Enter")
    assert banners.count() == 0
    first.context.close()


def check_typing(browser, url):
    """Text, cursor and focus survive a redraw caused by another window."""
    (one, two), a_code, _ = demo_case()
    page, other, _ = windows(browser, url, one, two, two)
    page.check("#pt-override")
    reason, code = "#pt-override-reason", "#pt-code-form input"
    page.click(".pt-new-code summary")
    for number, field in enumerate((reason, code, "#pt-corpus-q")):
        page.click(field)
        page.keyboard.type("Weil es")
        page.keyboard.press("ArrowLeft")
        page.keyboard.press("ArrowLeft")
        page.keyboard.press("Shift+ArrowLeft")
        if other.locator(".pt-new-code[open]").count():
            other.click(".pt-new-code summary")
        add_code(other, f"Neu {number}")
        page.locator("#pt-assess-col .category-chip", has_text=f"Neu {number}").wait_for()
        page.keyboard.type("-")
        assert page.input_value(field) == "Weil-es"
    page.fill("#pt-corpus-q", "")
    page.click(code)
    mark(other, a_code, 0)
    page.wait_for_function("key => window.__PRISMA_TEST__.drafts()[key]", arg="demo:" + two)
    assert page.input_value(code) == "Weil-es"
    assert page.evaluate("document.activeElement.name") == "label"
    page.context.close()


def check_cleared_storage(browser, url):
    """After the storage was cleared nothing is called saved, and saving puts the work back."""
    (one, two), a_code, b_code = demo_case()
    page, other = windows(browser, url, one, two)
    for code in (a_code, b_code):
        mark(page, code, 0)
    page.click("#pt-record")
    assert "1" in recorded(page)
    other.evaluate("localStorage.clear()")
    page.locator("#pt-save-status", has_text="Nicht mehr gespeichert").wait_for()
    assert "0" in recorded(page)
    assert stored(page)["decisions"] == {}
    page.click("#pt-record")
    assert set(stored(page)["decisions"]) == {one}
    assert "1" in recorded(page)
    # Without a notice of the clearing, a new snapshot must not look like a removal.
    page.evaluate("localStorage.clear()")
    other.goto(url + "?paper=" + two)
    mark(other, a_code, 20)
    page.locator("#pt-save-status", has_text="Nicht mehr gespeichert").wait_for()
    assert stored(page)["decisions"] == {}
    page.click("#pt-record")
    assert set(stored(page)["decisions"]) == {one}
    assert "demo:" + two in stored(page)["drafts"]
    page.context.close()


def check_full_storage(browser, url):
    """A failed save is announced, does not count as saved and can be repeated."""
    (one, two), a_code, b_code = demo_case()
    page, other = windows(browser, url, one, two)
    page.evaluate(FILL)
    mark(page, a_code, 0)
    status = page.locator("#pt-save-status")
    assert "Nicht gespeichert" in status.inner_text()
    mark(page, b_code, 0)
    page.click("#pt-record")
    assert stored(page)["decisions"] == {}
    assert "0" in recorded(page)
    page.click('.pt-nav-item[data-i="0"]')
    assert "nicht gespeichert" in page.inner_text("#pt-provenance")
    # An added code is refused rather than used under a key another window may assign.
    add_code(page, "Ohne Platz")
    assert "Ohne Platz" not in page.inner_text("#pt-assess-col")
    assert "Browserspeicher ist voll" in page.evaluate("document.querySelector('#pt-code-form input').validationMessage")
    page.evaluate(FREE)
    page.click("#pt-code-form button")
    page.locator("#pt-assess-col .category-chip", has_text="Ohne Platz").wait_for()
    page.click("#pt-record")
    assert set(stored(page)["decisions"]) == {one}
    assert "1" in recorded(page)
    add_code(other, "Mit Platz")
    page.locator("#pt-assess-col", has_text="Mit Platz").wait_for()
    assert [c["label"] for c in stored(page)["codes"]] == ["Ohne Platz", "Mit Platz"]
    page.context.close()


def check_earlier_editor(browser, url):
    """A window with an earlier editor writes back an old state. A removal here still counts."""
    (one, two), a_code, b_code = demo_case()
    page, other = windows(browser, url, one, two)
    key = "Object.keys(localStorage).find(key => key.includes('prisma-state'))"
    write = f"text => localStorage.setItem({key}, text)"
    mark(other, a_code, 0)
    page.wait_for_function("key => window.__PRISMA_TEST__.drafts()[key]", arg="demo:" + two)
    old = json.loads(page.evaluate(f"localStorage.getItem({key})"))
    old.pop("shared", None)
    for code in (a_code, b_code):
        mark(page, code, 0)
    page.click("#pt-record")
    other.evaluate(write, json.dumps(old))
    page.locator("#pt-save-status", has_text="früheren Fassung").wait_for()
    assert set(stored(page)["decisions"]) == {one}
    assert "1" in recorded(page)
    removed = json.loads(page.evaluate(f"localStorage.getItem({key})"))
    assert removed["shared"]
    removed["reviewers"]["demo"] = {}
    other.evaluate(write, json.dumps(removed))
    page.locator('.pt-nav [data-status="erfasst"]', has_text="0").wait_for()
    page.context.close()


def check_codes(browser, url):
    """An added code reaches open windows without a coding and interrupts nobody."""
    (one, two), a_code, _ = demo_case()
    page, other, _ = windows(browser, url, one, two, two)
    page.click(".pt-new-code summary")
    page.fill("#pt-code-form input", "Halb getippt")
    add_code(other, "Neuer Code")
    page.locator("#pt-assess-col .category-chip", has_text="Neuer Code").wait_for()
    mark(other, a_code, 0)
    page.wait_for_function("key => window.__PRISMA_TEST__.drafts()[key]", arg="demo:" + two)
    assert page.input_value("#pt-code-form input") == "Halb getippt"
    page.fill("#pt-code-form input", "Neuer Code")
    page.select_option("#pt-code-form select", "perspective")
    page.click("#pt-code-form button")
    assert "anderen Gruppe" in page.evaluate("document.querySelector('#pt-code-form input').validationMessage")
    page.context.close()


def check_windows(browser, url):
    """Two windows share the browser storage. Neither may put back an older state."""
    demo = json.loads(DEMO.read_text(encoding="utf-8"))
    one, two = (paper["id"] for paper in demo["papers"][:2])
    groups = demo["schema"]["groups"]
    a_code, b_code = groups["object"][0], groups["perspective"][0]
    # The third window never hears of a change, like one the browser has suspended.
    context = browser.new_context()
    context.set_default_timeout(5000)
    first, second, deaf = (context.new_page() for _ in range(3))
    deaf.add_init_script("addEventListener('storage', e => e.stopImmediatePropagation(), true)")
    first.goto(url + "?paper=" + one)
    second.goto(url + "?paper=" + two)
    deaf.goto(url + "?paper=" + two)
    codes = ["Erster Code", "Zweiter Code"]
    for page, code, term in ((first, codes[0], "alpha"), (deaf, codes[1], "beta")):
        add_code(page, code)
        page.fill("#pt-intext", term)
        page.press("#pt-intext", "Enter")
        pin(page, a_code)
        pin(page, b_code)
        page.click("#pt-record")
    for page in (first, second):
        page.locator('.pt-nav [data-status="erfasst"]', has_text="2").wait_for()
    first.reload()
    state = stored(first)
    assert set(state["decisions"]) == {one, two}
    assert [c["label"] for c in state["codes"]] == codes
    assert set(state["terms"]["history"]) >= {"alpha", "beta"}
    assert codes[1] in first.inner_text("#pt-assess-col")
    # Both windows change the same paper. The person decides, and nothing is replaced before.
    for keep, offset in (("mine", 0), ("other", 20)):
        first.goto(url + "?paper=" + one)
        deaf.goto(url + "?paper=" + one)
        for page, start in ((first, offset), (deaf, offset + 10)):
            select(page, 1, start, start + 8)
            page.click(f'#pt-pinmenu [data-cat="{a_code}"]')
        here = deaf.evaluate("window.__PRISMA_TEST__.drafts()")["demo:" + one]
        there = first.evaluate("window.__PRISMA_TEST__.drafts()")["demo:" + one]
        assert here["evidence"] != there["evidence"]
        shown = deaf.inner_text(".pt-conflict")
        text = deaf.locator("#pt-doc p").nth(1).inner_text()
        for start in (offset, offset + 10):
            assert "„" + text[start:start + 8].strip() + "“" in shown
        assert stored(deaf)["drafts"]["demo:" + one]["evidence"] == there["evidence"]
        deaf.click(f'[data-window="{keep}"]')
        chosen = here if keep == "mine" else there
        assert deaf.locator(".pt-conflict").count() == 0
        assert stored(deaf)["drafts"]["demo:" + one]["evidence"] == chosen["evidence"]
        first.wait_for_function("""([key, expected]) =>
            JSON.stringify(window.__PRISMA_TEST__.drafts()[key].evidence) === expected""",
            arg=["demo:" + one, json.dumps(chosen["evidence"], ensure_ascii=False, separators=(",", ":"))])
    context.close()
    print("PASS two windows keep each other's codings, codes and terms, and a conflict is decided")


def check_export(browser, folder):
    """Passages, reasons, decisions and a draft reach the export, and the bridge reads that file."""
    config = json.loads(DEMO.read_text(encoding="utf-8"))
    _, a_code, b_code = demo_case()
    config["schema"]["exclusion_reasons"] = ["Duplicate", "Language"]
    text = config["papers"][0]["text"]
    numbers = range(1, 5)
    inputs = {
        "config": config,
        "references": [{"id": n, "title": f"Work {n}", "type": "book"} for n in numbers],
        "selections": [{"reference": n, "library": "example", "item": f"item{n}", "attachment": "scan",
                        "version": "excerpt", "text": text} for n in numbers],
    }
    for name, value in inputs.items():
        (folder / f"{name}.json").write_text(json.dumps(value), encoding="utf-8")

    def bridge(mode, *files):
        paths = [str(folder / name) for name in ("config.json", "references.json", "selections.json", *files)]
        return subprocess.run(["node", "scripts/bridge.mjs", mode, *paths], cwd=ROOT,
                              capture_output=True, text=True, encoding="utf-8")

    assert bridge("import", "review-project.json").returncode == 0
    papers = json.loads((folder / "review-project.json").read_text(encoding="utf-8"))["papers"]
    ids = [paper["id"] for paper in papers]
    build(folder / "review-project.json", folder / "review.html")
    page, = windows(browser, (folder / "review.html").as_uri(), ids[0])
    mark(page, a_code, 0)
    mark(page, b_code, 0)
    page.click("#pt-record")
    for number, reason in ((1, "Language"), (2, "Duplicate")):
        page.click(f'.pt-nav-item[data-i="{number}"]')
        mark(page, a_code, 0)
        page.click(f'[data-reason="{reason}"]')
        page.click("#pt-record")
    # Of two passages on one code the second is removed, and the draft stays unsaved.
    page.click('.pt-nav-item[data-i="3"]')
    drafted = "key => window.__PRISMA_TEST__.drafts()[key].evidence"
    mark(page, a_code, 0)
    kept = page.evaluate(drafted, "demo:" + ids[3])
    mark(page, a_code, 20)
    page.locator(".pt-evid-x").nth(1).click()
    with page.expect_download() as download:
        page.click(".pt-trial-export")
    data = json.loads(download.value.path().read_text(encoding="utf-8"))
    decisions = data["review"]["decisions"]
    assert [(decisions[i]["decision"], decisions[i]["reason"]) for i in ids[:3]] == [
        ("Unclear", None), ("Exclude", "Language"), ("Exclude", "Duplicate")]
    assert set(data["drafts"]) == {"demo:" + ids[3]}
    assert data["drafts"]["demo:" + ids[3]]["evidence"] == kept
    versions = {paper["id"]: paper["version_id"] for paper in papers}
    assert {source["id"]: source.get("version_id") for source in data["sources"]} == versions
    for i, entry in [*decisions.items(), (ids[3], {"evidence": kept})]:
        for pins in entry["evidence"].values():
            assert all((pin["paper_id"], pin["version_id"]) == (i, versions[i]) for pin in pins)

    assert bridge("export", "bundle", download.value.path()).returncode == 0
    observations = json.loads((folder / "bundle/observations.json").read_text(encoding="utf-8"))["observations"]
    assert {o["version_id"]: o["decision"] for o in observations} == {
        versions[i]: decisions[i]["decision"] for i in ids[:3]}
    decisions[ids[0]]["evidence"][a_code][0]["reviewer"] = "other"
    (folder / "export.json").write_text(json.dumps(data), encoding="utf-8")
    assert "Evidence actor mismatch" in bridge("export", "foreign", "export.json").stderr
    assert not (folder / "foreign").exists()
    page.context.close()
    print("PASS passages, reasons, decisions and drafts in the export and its evidence bundle")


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
    assert "0" in recorded(page)
    pin(page, "Lesen")
    pin(page, "Zugang")
    page.click("#pt-record")
    assert page.evaluate("Object.keys(localStorage).every(k => k.startsWith('slrCrafter/'))")
    # The same articles and codes do not make this an export of the demo.
    with page.expect_download() as download:
        page.click(".pt-trial-export")
    build(DEMO, target)
    page.goto(target.as_uri() + "?paper=" + first["id"])
    page.get_by_text("Vergleichen", exact=True).click()
    page.set_input_files("dialog input", download.value.path())
    page.locator('dialog [role="status"]', has_text="Kein passender Export").wait_for()
    assert not page.locator('dialog [data-ref^="import:"]').count()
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
        for check_case in (check_windows, check_conflict_keeps_one, check_conflict_is_not_saved,
                           check_removal, check_held_key, check_typing, check_full_storage, check_cleared_storage,
                           check_earlier_editor, check_codes):
            check_case(browser, target.as_uri())
        check_export(browser, Path(scratch))
        print("PASS conflicts, full storage, an earlier editor and new codes lose nothing unnoticed")
        assert not failures, failures
        browser.close()
