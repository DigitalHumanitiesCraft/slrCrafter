"""Exercise the same PRISM workspace against two project configurations."""
import json
import subprocess
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from traceback import print_exception

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
DEMO = ROOT / "tests/example.json"


def build(source, target):
    subprocess.run(
        ["node", "scripts/build.mjs", str(source), str(target)],
        cwd=ROOT, check=True,
    )


def export(page, name="Anna Muster"):
    page.click(".pt-trial-export")
    page.fill("#pt-own-name", name)
    page.press("#pt-own-name", "Enter")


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


def whole(text, start, end):
    """The selection the editor stores, extended to the words it cuts."""
    while start and text[start].isalnum() and text[start - 1].isalnum():
        start -= 1
    while end < len(text) and text[end - 1].isalnum() and text[end].isalnum():
        end += 1
    return text[start:end].strip()


def check_annotations(page, url):
    page.goto(url)
    select(page, 0, 4, 32)
    page.click('#pt-pinmenu [data-cat="kategorie_5"]')
    select(page, 0, 15, 62)
    page.click('#pt-pinmenu [data-cat="kategorie_1"]')
    page.reload()
    overlap = page.locator('#pt-doc mark[data-annotations*=" "]').first
    overlap.wait_for()
    overlap.click()
    assert page.locator("dialog section").count() == 2
    page.keyboard.press("Escape")
    page.select_option("#pt-annotations select", "Kategorie 5")
    mark = page.locator("#pt-doc .pt-annotation").first
    assert mark.inner_text() == whole(page.locator("#pt-doc p").first.inner_text(), 4, 32)
    page.click('#pt-assess-col [data-evidence="own:kategorie_5:0"]')
    assert mark.evaluate("el => el === document.activeElement")
    page.keyboard.press("Enter")
    page.get_by_text("Textstelle ändern", exact=True).click()
    select(page, 1, 0, 35)
    assert mark.inner_text() == whole(page.locator("#pt-doc p").nth(1).inner_text(), 0, 35)
    second = page.locator("#pt-doc p").nth(1).inner_text()
    mark.click()
    page.select_option("dialog select", "kategorie_6")
    page.get_by_text("Kategorie ändern", exact=True).click()
    page.locator('[data-annotations="own:kategorie_6:0"]').first.click()
    page.select_option("dialog select", "kategorie_4")
    page.get_by_text("Zusätzlich codieren", exact=True).click()
    page.locator('#pt-doc mark[data-annotations*=" "]').first.click()
    page.locator("dialog section").filter(has=page.get_by_text("Kategorie 4", exact=True).and_(page.locator("strong"))).locator(".pt-remove-pin").click()
    page.fill("#pt-intext", "Volltext")
    page.press("#pt-intext", "Enter")
    page.wait_for_selector("#pt-doc .pt-hit")
    assert page.locator("#pt-doc .pt-annotation").count() >= 2
    page.click("#pt-record")
    with page.expect_download() as downloaded:
        export(page)
    data = json.loads(downloaded.value.path().read_text(encoding="utf-8"))
    ev = data["review"]["decisions"]["artikel-1"]["evidence"]["kategorie_6"][0]
    assert ev["anchor"]["end"] - ev["anchor"]["start"] == len(whole(second, 0, 35))
    assert ev["reviewer"] == "demo" and ev["modified_at"] and ev["ts"]
    page.goto(url)
    page.locator("#pt-doc p").first.wait_for()
    assert not page.get_by_text("Textstellen vergleichen", exact=True).count()  # nothing to compare yet
    # Another person's export joins list, table and passages, and never the own work.
    before = stored(page)
    data.pop("name")  # as earlier editors exported it
    data["codebook"]["categories"].append({"key": "user_1", "label": "Fremder Code", "color": "#236e70"})
    record = data["review"]["decisions"]["artikel-1"]
    record["decision"], record["categories"] = "Exclude", {"kategorie_1": 2, "user_1": 2}
    page.set_input_files(".pt-peer-file", {"name": "Export B.json", "mimeType": "application/json",
                                           "buffer": json.dumps(data).encode()})
    page.click("text=Nein, nur vergleichen")
    page.locator("#pt-save-status", has_text="1 Bewertung aus Export B.json").wait_for()
    assert "Fremder Code" in page.inner_text("#pt-assess-col")
    assert page.inner_text(DISPUTED) == "Uneinig 2"
    assert stored(page) == before
    page.get_by_text("Textstellen vergleichen", exact=True).click()
    page.select_option('dialog [aria-label="Alle Bearbeitenden"]', label="Export B")
    assert page.locator('dialog [data-ref^="peer-"]').count() and not page.locator('dialog [data-ref^="own:"]').count()
    page.keyboard.press("Escape")
    # A damaged file and one with a hostile label change nothing that is shown.
    record["evidence"]["kategorie_1"] = [{"snippet": 5}]
    page.set_input_files(".pt-peer-file", {"name": "kaputt.json", "mimeType": "application/json",
                                           "buffer": json.dumps(data).encode()})
    page.locator("#pt-save-status", has_text="keine Bewertung").wait_for()
    assert "kaputt" not in page.inner_text("#pt-assess-col")
    # A legacy quote with no unique text match must never select the first occurrence.
    page.evaluate("localStorage.clear()")
    page.reload()
    p = page.locator("#pt-doc p").nth(1)
    start = p.inner_text().index("die")
    select(page, 1, start, start + 3)
    page.click('#pt-pinmenu [data-cat="kategorie_5"]')
    page.reload()
    assert p.locator("mark.pt-annotation").inner_text() == "die"
    page.evaluate("""() => {
        const key = Object.keys(localStorage).find(k => k.includes('-state/'));
        const snapshot = JSON.parse(localStorage.getItem(key));
        const pin = Object.values(snapshot.drafts)[0].evidence.kategorie_5[0];
        delete pin.anchor;
        localStorage.setItem(key,JSON.stringify(snapshot));
    }""")
    page.reload()
    assert "nicht eindeutig gefunden" in page.inner_text("#pt-annotations")
    assert page.locator("#pt-doc mark.pt-annotation").count() == 0
    assert page.locator(".pt-evid-row").count() == 1
    page.set_viewport_size({"width": 390, "height": 810})
    page.goto(url.replace("artikel-1", "artikel-3"))
    page.click("#pt-show-peers")
    page.get_by_text("Textstellen vergleichen", exact=True).click()
    assert page.evaluate("document.querySelector('dialog').scrollWidth <= innerWidth")
    page.keyboard.press("Escape")
    print("PASS overlapping marks, navigation, editing, search, persistence and comparison")


DISPUTED = '.pt-nav [data-status="uneinig"]'
CODE = '.pt-code-form[data-group="gruppe_1"] input'


def add_code(page, label, group="gruppe_1"):
    form = f'.pt-code-form[data-group="{group}"]'
    page.click(f".pt-new-code:has({form}) summary")
    page.fill(form + " input", label)
    page.click(form + " button")


def stored(page):
    return page.evaluate("""() => {
        const read = part => JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => k.includes(part))));
        const {reviewers, drafts} = read('-state/') || {reviewers: {}, drafts: {}};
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
    return [paper["id"] for paper in demo["papers"][:2]], groups["gruppe_1"][0], groups["gruppe_2"][0]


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
    later = whole(deaf.locator("#pt-doc p").nth(1).inner_text(), 40, 48)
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
    reason, code = "#pt-override-reason", CODE
    page.locator(".pt-new-code summary").first.click()
    for number, field in enumerate((reason, code, "#pt-corpus-q")):
        page.click(field)
        page.keyboard.type("Weil es")
        page.keyboard.press("ArrowLeft")
        page.keyboard.press("ArrowLeft")
        page.keyboard.press("Shift+ArrowLeft")
        if other.locator(".pt-new-code[open]").count():
            other.locator(".pt-new-code summary").first.click()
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
    assert "Browserspeicher ist voll" in page.locator(CODE).evaluate("el => el.validationMessage")
    page.evaluate(FREE)
    page.locator(".pt-code-form button").first.click()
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
    key = "Object.keys(localStorage).find(key => key.includes('-state/'))"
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


def check_earlier_format(browser, url):
    """Work that an earlier editor stored under other format names opens in this one."""
    (one, _), a_code, b_code = demo_case()
    page, = windows(browser, url, one)
    for code in (a_code, b_code):
        mark(page, code, 0)
    page.click("#pt-record")
    saved = stored(page)["decisions"]
    page.evaluate("""() => {
        const key = Object.keys(localStorage).find(k => k.includes('-state/'));
        localStorage.setItem(key.replace('slrcrafter-', 'earlier-name-'), localStorage.getItem(key));
        localStorage.removeItem(key);
    }""")
    page.reload()
    page.locator("#pt-doc p").first.wait_for()
    assert "1" in recorded(page)
    assert page.evaluate("__PRISMA_TEST__.getState().reviewers.demo") == saved
    page.context.close()


def check_codes(browser, url):
    """An added code reaches open windows without a coding and interrupts nobody."""
    (one, two), a_code, _ = demo_case()
    page, other, _ = windows(browser, url, one, two, two)
    page.locator(".pt-new-code summary").first.click()
    page.fill(CODE, "Halb getippt")
    add_code(other, "Neuer Code", "gruppe_2")
    page.locator("#pt-assess-col .category-chip", has_text="Neuer Code").wait_for()
    mark(other, a_code, 0)
    page.wait_for_function("key => window.__PRISMA_TEST__.drafts()[key]", arg="demo:" + two)
    assert page.input_value(CODE) == "Halb getippt"
    page.fill(CODE, "Neuer Code")
    page.press(CODE, "Enter")
    assert "anderen Gruppe" in page.locator(CODE).evaluate("el => el.validationMessage")
    page.context.close()


def check_windows(browser, url):
    """Two windows share the browser storage. Neither may put back an older state."""
    demo = json.loads(DEMO.read_text(encoding="utf-8"))
    one, two = (paper["id"] for paper in demo["papers"][:2])
    groups = demo["schema"]["groups"]
    a_code, b_code = groups["gruppe_1"][0], groups["gruppe_2"][0]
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
            assert "„" + whole(text, start, start + 8) + "“" in shown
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


def load(page, data, answer=None, name="Datei.json"):
    page.set_input_files(".pt-peer-file", {"name": name, "mimeType": "application/json", "buffer": json.dumps(data).encode()})
    if answer:
        page.click("text=" + answer)


def check_own_file(browser, url):
    """An export names its author, continues the work in another browser and never overwrites unasked."""
    (one, two), a_code, b_code = demo_case()
    page, = windows(browser, url, one)
    page.click(f'.pt-new-code:has([data-group="gruppe_1"]) summary')
    page.fill('.pt-code-form[data-group="gruppe_1"] [name="label"]', "Eigene Kategorie")
    page.press('.pt-code-form[data-group="gruppe_1"] [name="label"]', "Enter")
    mark(page, "user_1", 0)
    mark(page, b_code, 0)
    page.click("#pt-record")
    page.click('.pt-nav-item[data-i="1"]')
    mark(page, a_code, 0)  # stays a draft
    with page.expect_download() as download:
        export(page, "  Änne  O'Neil ")
    assert download.value.suggested_filename == "beispielprojekt-Änne-O-Neil.json"
    data = json.loads(download.value.path().read_text(encoding="utf-8"))
    assert data["name"] == "Änne O'Neil"
    mine = stored(page)
    page.click(".pt-trial-export")
    assert page.input_value("#pt-own-name") == "Änne O'Neil"
    page.keyboard.press("Escape")
    # everything is here already
    load(page, data, "Ja, weiterarbeiten")
    page.locator("#pt-save-status", has_text="schon vorhanden").wait_for()
    assert stored(page) == mine
    page.context.close()

    # another browser, where the number of the added category is taken by another one
    page, = windows(browser, url, two)
    page.click(f'.pt-new-code:has([data-group="gruppe_2"]) summary')
    page.fill('.pt-code-form[data-group="gruppe_2"] [name="label"]', "Andere Kategorie")
    page.press('.pt-code-form[data-group="gruppe_2"] [name="label"]', "Enter")
    load(page, data, "Ja, weiterarbeiten")
    page.locator("#pt-save-status", has_text="2 Bewertungen als eigene Arbeit geladen").wait_for()
    there = stored(page)
    assert there["decisions"][one]["categories"] == {"user_2": 1, b_code: 1}
    assert list(there["decisions"][one]["evidence"]) == ["user_2", b_code]
    assert there["drafts"]["demo:" + two]["cats"] == {a_code: 1}
    assert "1" in recorded(page)
    page.reload()
    page.locator("#pt-doc .pt-annotation").first.wait_for()
    assert stored(page) == there

    # both sides changed: the browser keeps its version until a choice, and either can win
    page.click(f'.pt-nav-item[data-i="1"]')
    mark(page, a_code, 20)
    changed = stored(page)
    for button, kept in (("other", changed["drafts"]), ("mine", there["drafts"])):
        load(page, data, "Ja, weiterarbeiten")
        page.locator(".pt-conflict", has_text="Die Datei enthält eine andere Bewertung").wait_for()
        assert stored(page) == changed
        page.click(f'[data-window="{button}"]')
        page.locator(".pt-conflict").wait_for(state="detached")
        got = stored(page)["drafts"]["demo:" + two]["evidence"]
        assert got == kept["demo:" + two]["evidence"]

    # a file of somebody else is a comparison and never own work
    before = stored(page)
    data["name"] = "Berta"
    load(page, data, "Nein, nur vergleichen")
    page.locator("#pt-save-status", has_text="1 Bewertung von Berta zum Vergleich geladen").wait_for()
    assert stored(page) == before
    # the same work marked again is no conflict, and a part that cannot be loaded is named
    data["name"] = "Änne O'Neil"
    page.click('.pt-nav-item[data-i="0"]')
    page.locator("#pt-record").wait_for()
    same = json.loads(json.dumps(data))
    for pins in same["review"]["decisions"][one]["evidence"].values():
        pins[0]["ts"] = "2026-01-01T00:00:00Z"
    same["drafts"] = {}
    same["review"]["decisions"][one]["ts"] = "2026-01-01T00:00:00Z"
    load(page, same, "Ja, weiterarbeiten")
    page.locator("#pt-save-status", has_text="schon vorhanden").wait_for()
    same["review"]["decisions"][one]["version_id"] = "other"
    next(s for s in same["sources"] if s["id"] == one)["version_id"] = "other"
    load(page, same, "Ja, weiterarbeiten")
    page.locator("#pt-save-status", has_text="Nicht geladen: 1 Artikel").wait_for()
    # a decision on an earlier text is named even where the list of sources is up to date
    next(s for s in same["sources"] if s["id"] == one)["version_id"] = data["review"]["decisions"][one]["version_id"]
    same["review"]["decisions"]["entfernt"] = same["review"]["decisions"][one]
    load(page, same, "Ja, weiterarbeiten")
    page.locator("#pt-save-status", has_text="Nicht geladen: 2 Artikel").wait_for()
    # a draft over a saved decision: the button names the decision that a choice would remove
    page.click('.pt-judgements [data-cat="kategorie_3"]')
    load(page, data, "Ja, weiterarbeiten")
    page.locator('[data-window="other"]', has_text="darüber ein Entwurf").wait_for()
    page.click('[data-window="other"]')
    page.locator(".pt-conflict").wait_for(state="detached")
    page.click("#pt-discard")
    assert stored(page)["decisions"] == before["decisions"]
    before = stored(page)
    # a value of the wrong kind would stop the page at every later start
    hostile = json.loads(json.dumps(data))
    hostile["drafts"]["demo:" + two]["overrideReason"] = {"toString": 1}
    load(page, hostile)
    page.locator("#pt-save-status", has_text="keine Bewertung").wait_for()
    # a category the project does not know, or a damaged draft, loads nothing
    data["codebook"]["categories"][0]["label"] = "Unbekannt"
    load(page, data, "Ja, weiterarbeiten")
    page.locator("#pt-save-status", has_text="Nichts wurde geladen").wait_for()
    data["drafts"]["demo:" + two]["evidence"] = {a_code: [{"snippet": 5}]}
    load(page, data)
    page.locator("#pt-save-status", has_text="keine Bewertung").wait_for()
    assert stored(page) == before
    page.context.close()


def check_whole_words(browser, url):
    """A selection cut inside words stores whole words, also across the marks of a search."""
    page = browser.new_page()
    page.goto(url + "?paper=artikel-1")
    page.locator("#pt-doc p").nth(1).wait_for()
    text = page.locator("#pt-doc p").first.inner_text()
    word = text.index("Volltext")
    page.fill("#pt-intext", "lltex")
    page.press("#pt-intext", "Enter")
    page.locator("#pt-doc .pt-hit").first.wait_for()
    select(page, 0, word + 4, word + 11)
    assert page.inner_text(".pt-pinmenu-snip") == "Volltext von"
    page.keyboard.press("Escape")
    # a selection on word borders stays as it is, and so does the block border
    select(page, 0, word, word + 8)
    assert page.inner_text(".pt-pinmenu-snip") == "Volltext"
    page.keyboard.press("Escape")
    select(page, 1, 1, 3)
    assert page.inner_text(".pt-pinmenu-snip") == "Ein"
    page.keyboard.press("Escape")
    # a passage across two paragraphs could not be quoted later, a whole paragraph can
    across = """([start, end, last]) => {
        const p = document.querySelectorAll('#pt-doc p'), r = new Range();
        r.setStart(p[start].firstChild, 0);
        r.setEnd(p[end].firstChild, last);
        getSelection().removeAllRanges();
        getSelection().addRange(r);
        p[start].dispatchEvent(new MouseEvent('mouseup', {bubbles: true}));
    }"""
    page.reload()
    page.locator("#pt-doc p").nth(1).wait_for()
    page.evaluate(across, [0, 1, 3])
    assert not page.locator(".pt-pinmenu-snip").is_visible()
    assert "eines Absatzes" in page.inner_text("#pt-annotations [aria-live]")
    page.evaluate(across, [0, 1, 0])  # how a browser reports a triple click
    assert page.locator(".pt-pinmenu-snip").is_visible()
    page.close()


def check_disagreement(browser, url):
    """Two reviewers who decide differently are found, compared and reached by the next button."""
    page = browser.new_page()
    page.goto(url)
    page.locator("#pt-doc p").first.wait_for()
    # the example brings two assessments that differ on one article
    assert page.inner_text(DISPUTED) == "Uneinig 1"
    peers = """(second) => {
        const T = window.__PRISMA_TEST__, ids = EC.getAllPapers().map(p => p.id);
        const rec = (decision, categories, evidence = {}) => ({decision, categories, evidence, ts: '2026-12-01T10:00:00Z'});
        const yes = {kategorie_1: 2, kategorie_5: 2};
        const records = f => Object.fromEntries(ids.map((id, i) => [id, f(i)]));
        T.setPeerTracks({
            ra: {label: 'Person A', records: records(() => rec('Include', yes, {kategorie_5: [{snippet: 'x', term: 'x', source_layer: 'paper'}]}))},
            rb: {label: 'Person B', records: records(i => i === 1 || i === second ? rec('Exclude', {kategorie_1: 2, kategorie_6: 1}) : rec('Include', yes))}
        });
        T.renderScreening();
    }"""
    page.evaluate(peers, 2)
    assert page.inner_text(DISPUTED) == "Uneinig 2"
    assert page.inner_text("#pt-next").startswith("Nächstes offen")  # others' work leaves the own open
    page.click(DISPUTED)
    assert page.inner_text("#pt-next").startswith("Nächste Uneinigkeit")
    page.click("#pt-next")
    assert page.evaluate("__PRISMA_TEST__.getState().index") == 1
    # others could steer the own judgement, so neither their columns nor their passages nor their decision show
    pending = page.locator(".pt-others-pending")
    assert pending.inner_text().startswith("2 andere Bewertungen erscheinen nach dem Speichern")
    assert not page.locator(".pt-judgements td:not([colspan])").count() and "Person A" not in page.inner_text("body")
    assert not page.locator("#pt-doc .pt-annotation").count()
    page.click("#pt-show-peers")
    assert page.locator(".pt-judgements thead th").all_inner_texts() == ["Ich", "Person A", "Person B"]
    rows = """() => [...document.querySelectorAll('.pt-judgements .pt-dim tr')].filter(r => r.querySelector('.category-chip'))
        .map(r => [r.querySelector('.chip-label').textContent, ...[...r.querySelectorAll('td')].map(c => c.innerText.trim().split(/\\s/)[0]), r.className])"""
    seen = {row[0]: row[1:] for row in page.evaluate(rows)}
    assert seen["Kategorie 1"] == ["ja", "ja", ""], seen  # an untouched own column differs from nobody
    assert seen["Kategorie 5"] == ["ja", "nein", "is-different"] and seen["Kategorie 6"] == ["nein", "teilweise", "is-different"], seen
    assert page.locator(".pt-outcome-rows tr").first.locator("td").all_inner_texts() == ["Einschluss", "Ausschluss"]
    page.click("#pt-show-peers")
    assert not page.locator(".pt-judgements thead").count()
    # the own assessment opens them, without another click
    page.click('.pt-judgements [data-cat="kategorie_1"]')
    assert page.inner_text(".pt-why") == "In Gruppe 2 trifft nichts zu."
    assert not page.locator(".pt-judgements thead").count()
    page.click('.pt-judgements [data-cat="kategorie_6"]')
    assert page.inner_text(".pt-why") == "In jeder Gruppe trifft eine Kategorie zu." and page.inner_text("#pt-decision") == "Einschluss"
    page.click("#pt-record")
    # saving stays on the article, or nobody would see what it reveals
    assert page.evaluate("__PRISMA_TEST__.getState().index") == 1
    assert page.locator(".pt-judgements thead th").count() == 3 and not pending.count()
    assert {row[0]: row[-1] for row in page.evaluate(rows)}["Kategorie 6"] == "is-different"
    assert page.locator(".pt-nav-item").count() == 2
    assert "Entscheidung uneinig" in page.locator(".pt-nav-m").first.inner_text()
    assert page.locator(".pt-mark-uneinig").count() == 2
    assert page.evaluate("""() => {
        const T = window.__PRISMA_TEST__;
        T.readFilterQuery(new URLSearchParams('status=uneinig'));
        return T.getState().statusFilter;
    }""") == "uneinig"
    page.click(DISPUTED)
    page.click('.pt-nav [data-status="alle"]')
    page.keyboard.press("Enter")  # the focus stayed on the control
    assert page.evaluate("document.activeElement.dataset.status") == "alle"
    assert page.locator(".pt-nav-item").count() > 2
    # the columns follow the assignment, whichever file arrived first
    assert page.evaluate("""() => {
        const T = window.__PRISMA_TEST__, first = EC.getAllPapers()[0];
        T.setAssignment({schema: 'slrcrafter-assignment/1.0', reviewers: [{key: 'rb', label: 'B'}, {key: 'ra', label: 'A'}], assignments: {}});
        const keys = T.peerKeysFor(first);
        T.setAssignment(null);
        return keys;
    }""") == ["rb", "ra"]
    # the last disputed paper leads nowhere, so there is no button
    page.evaluate(peers, 1)
    page.click(DISPUTED)
    assert not page.locator("#pt-next").count()
    page.close()


def check_quick_terms(browser, url):
    """The search offers one line of terms, and a stem is recognisable as one."""
    page = browser.new_page()
    page.goto(url)
    page.locator("#pt-doc p").first.wait_for()
    assert page.locator(".pt-intext-hits .pt-qchip").count() <= 4
    assert page.evaluate("""() => ['competenc', 'bias'].map(t => __PRISMA_TEST__.termLabel(t, 'competence and competency, bias and biased'))""") == ["competenc…", "bias"]
    # a searched word can be kept for a category, and the panel names each category once
    page.click("#pt-intext-cat-toggle")
    assert not page.locator("#pt-term-bar").is_visible()
    page.fill("#pt-intext", "Absatz")
    page.press("#pt-intext", "Enter")
    assert page.inner_text("#pt-term-bar label") == "„Absatz“ merken für"
    page.select_option("#pt-term-cat", "kategorie_4")
    page.click("#pt-term-save")
    assert "Absatz" in page.locator(".pt-intext-cat-group", has_text="Kategorie 4").inner_text()
    assert page.locator(".pt-term-column").count() == 3
    # disabled chips stay readable where the host page fades them
    page.add_style_tag(content=".category-chip[disabled] { opacity: .45 }")
    assert page.evaluate("""() => {
        const chip = document.createElement('button');
        chip.className = 'category-chip';
        chip.disabled = true;
        document.body.append(chip);
        return getComputedStyle(chip).opacity;
    }""") == "1"
    page.close()


def check_reading_start(browser, scratch):
    """Reading begins at the abstract; a summary at the end of the text is no beginning."""
    project = json.loads(DEMO.read_text(encoding="utf-8"))
    filler = "\n\n".join(["Some affiliation line of the publisher that is not the text itself."] * 30)
    body = "\n\n".join(["A sentence of the article that fills the page with running text."] * 90)
    project["papers"] = project["papers"][:2]
    project.pop("reviews")
    project["papers"][0]["text"] = filler + "\n\nA B S T R A C T\n\n" + body
    project["papers"][1]["text"] = body + "\n\nZusammenfassung\n\nThe end."
    source, target = scratch / "start.json", scratch / "start.html"
    source.write_text(json.dumps(project), encoding="utf-8")
    build(source, target)
    page = browser.new_page()
    page.goto(target.as_uri())
    page.wait_for_function("document.querySelector('#pt-reading-surface').scrollTop > 0")
    assert page.evaluate("""() => {
        const start = [...document.querySelectorAll('#pt-doc p')].find(p => p.textContent.startsWith('A B S'));
        const gap = start.getBoundingClientRect().top - document.querySelector('.pt-intext-bar').getBoundingClientRect().bottom;
        return gap >= 0 && gap < 40;
    }""")
    page.click('.pt-nav-item[data-i="1"]')
    page.wait_for_timeout(200)
    assert page.evaluate("document.querySelector('#pt-reading-surface').scrollTop") == 0
    page.close()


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
        export(page)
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
    page.locator("#page-tools .pt-trial-export").wait_for()
    assert page.locator("#pt-paper-title").inner_text() == demo["papers"][0]["title"]
    # An untouched publication asks for no exclusion reason, and the help opens on demand.
    assert page.inner_text("#pt-actions-hint") == "Noch nicht bewertet"
    assert not page.locator("#page-tools .pt-help p").is_visible()
    page.click("#page-tools .pt-help summary")
    assert page.locator("#page-tools .pt-help p").is_visible()
    # it closes with the next step elsewhere, since it lies over the workspace
    page.click("#pt-paper-title")
    assert not page.locator("#page-tools .pt-help p").is_visible()
    # A full text has no omission marks. A project of excerpts asks for them, see below.
    mark = "el => getComputedStyle(el, '::before').content"
    assert "[…]" not in page.locator("#pt-doc p").nth(1).evaluate(mark)
    # Ligatures set off by the converter join their word on one side or on both.
    repaired = page.evaluate("""() => ['Arti fi cial data in the fi eld', 'sta ff to o ff er',
        'bene /uniFB01 t of in fl uence, Zubo ff , 2019'].map(window.__PRISMA_TEST__.replaceGlyphNames)""")
    assert repaired == ["Artificial data in the field", "staff to offer", "benefit of influence, Zuboff, 2019"]
    assert page.locator(".pt-folder-action").count() == 0
    quote = page.locator("#pt-doc p").first.inner_text()
    add_code(page, "Eigener Begriff")
    pin(page, "user_1")
    pin(page, "kategorie_4")
    page.click("#pt-record")
    page.reload()
    with page.expect_download() as download:
        export(page)
    data = json.loads(download.value.path().read_text(encoding="utf-8"))
    first = demo["papers"][0]
    saved = data["review"]["decisions"][first["id"]]
    assert saved["actor"] == "human"
    assert saved["evidence"]["user_1"][0]["snippet"] == quote
    assert data["sources"][0]["doi"] == first["doi"]
    assert data["codebook"]["categories"][-1]["label"] == "Eigener Begriff"
    page.select_option('[data-filter="category"]', "user_1")
    assert first["author_year"] in page.inner_text("#pt-corpus-list")
    assert demo["papers"][1]["author_year"] not in page.inner_text("#pt-corpus-list")
    for width in (320, 390, 1280):
        page.set_viewport_size({"width": width, "height": 800})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    # Change the project at the same address to exercise browser cache isolation.
    demo["id"] = "alternate"
    demo["groups"] = ["Thema", "Kontext", "Methode"]
    demo["excerpts"] = True
    schema = demo["schema"]
    schema["categories"] = [c for c in schema["categories"] if c["key"] in ("kategorie_2", "kategorie_5", "kategorie_6")]
    schema["groups"] = {"thema": ["kategorie_5"], "kontext": ["kategorie_6"], "methode": ["kategorie_2"]}
    demo["terms"] = {}
    demo.pop("reviews")
    demo["comparison"] = {first["id"]: {"kategorie_5": [0]}}
    other = folder / "project.json"
    other.write_text(json.dumps(demo), encoding="utf-8")
    build(other, target)
    page.goto(target.as_uri())
    page.locator("#pt-doc p").first.wait_for()
    assert "Methode" in page.inner_text("#pt-assess-col")
    assert "[…]" in page.locator("#pt-doc p").nth(1).evaluate(mark)
    assert not page.get_by_text("Textstellen vergleichen", exact=True).count()  # a machine coding waits as well
    page.click("#pt-show-peers")
    page.get_by_text("Textstellen vergleichen", exact=True).click()
    assert "Maschinelle Codierung" in page.inner_text("dialog")
    page.keyboard.press("Escape")
    assert "Eigener Begriff" not in page.inner_text("body")
    assert "0" in recorded(page)
    pin(page, "kategorie_5")
    pin(page, "kategorie_6")
    derived = "categories => __PRISMA_TEST__.deriveDecision(categories)"
    assert page.evaluate(derived, {"kategorie_5": 2, "kategorie_6": 2}) == "Exclude"  # every group counts
    assert page.evaluate(derived, {"kategorie_5": 2, "kategorie_6": 2, "kategorie_2": 1}) == "Unclear"
    pin(page, "kategorie_2")
    page.click("#pt-record")
    assert page.evaluate("Object.keys(localStorage).every(k => k.startsWith('slrCrafter/'))")
    # The same articles and codes do not make this an export of the demo.
    with page.expect_download() as download:
        export(page)
    build(DEMO, target)
    page.goto(target.as_uri() + "?paper=" + first["id"])
    page.set_input_files(".pt-peer-file", download.value.path())
    page.locator("#pt-save-status", has_text="keine Bewertung").wait_for()
    assert "2 andere Bewertungen" not in page.inner_text("#pt-assess-col")
    print("PASS codebook change, retrieval, isolation, export and reflow")


def base(browser, url):
    tab = browser.new_page()
    tab.set_default_timeout(5000)
    failures = []
    tab.on("pageerror", lambda e: failures.append(str(e)))
    tab.on("request", lambda r: failures.append(r.url) if not r.url.startswith("file:") else None)
    with TemporaryDirectory() as scratch:
        check(tab, Path(scratch))
        tab.evaluate("localStorage.clear()")
        tab.goto("about:blank")
    check_annotations(tab, url + "?paper=artikel-1")
    assert not failures, failures


def check_large_counts(browser, url):
    """Counts of a large corpus stay inside the left column."""
    page = browser.new_page(viewport={"width": 1280, "height": 800})
    page.goto(url)
    page.wait_for_selector(".pt-status-seg")
    page.evaluate("document.querySelectorAll('.pt-status-seg button').forEach(b => b.textContent += '000')")
    assert page.evaluate("""() => {
        const edge = document.querySelector('.pt-nav input').getBoundingClientRect().right + 1;
        return [...document.querySelectorAll('.pt-seg-row > *, .pt-filter-select')].every(n => n.getBoundingClientRect().right <= edge);
    }""")
    page.close()


def check_category_colours(browser, url):
    """The colour of a category marks chips, the judgements of others and the list, and never stands alone."""
    page = browser.new_page(viewport={"width": 1280, "height": 800})
    page.goto(url)
    page.locator("#pt-doc p").first.wait_for()
    page.evaluate("""() => {
        const T = window.__PRISMA_TEST__, id = EC.getAllPapers()[0].id;
        const rec = categories => ({records: {[id]: {decision: 'Include', categories, ts: '2026-12-01T10:00:00Z'}}});
        T.setPeerTracks({ra: {label: 'A', ...rec({kategorie_1: 2, kategorie_5: 2})}, rb: {label: 'B', ...rec({kategorie_1: 2, kategorie_6: 1})}});
        T.renderScreening();
    }""")
    dots = page.locator(".pt-nav-item").first.locator(".pt-nav-cats")
    assert not dots.count()  # the categories of others wait like their columns
    page.click("#pt-show-peers")
    assert dots.get_attribute("title") == "Kategorie 1, Kategorie 5 (uneinig), Kategorie 6 (uneinig)"
    assert dots.locator(".chip-dot").count() == 3 and dots.locator(".is-ring").count() == 2
    assert page.evaluate("[...document.querySelectorAll('.pt-peer-level')].map(n => n.textContent)") == ["ja", "ja", "ja", "teilweise"]
    page.click('.pt-judgements [data-cat="kategorie_1"]')
    # a chosen chip is filled and checked, another one is white with its dot
    look = """key => {
        const chip = document.querySelector(`.pt-judgements [data-cat="${key}"]`);
        return [getComputedStyle(chip, '::before').content, getComputedStyle(chip.querySelector('.chip-dot')).display !== 'none'];
    }"""
    assert page.evaluate(look, "kategorie_1") == ['"\u2713"', False] and page.evaluate(look, "kategorie_5") == ["none", True]
    # white text on every category colour of the project
    page.evaluate("document.querySelectorAll('.pt-judgements .category-chip').forEach(n => n.setAttribute('aria-pressed', 'true'))")
    contrast = page.evaluate("""() => [...document.querySelectorAll('.pt-judgements .category-chip')].map(n => {
        const c = document.createElement('canvas').getContext('2d');
        c.fillStyle = getComputedStyle(n).backgroundColor;
        c.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...c.getImageData(0, 0, 1, 1).data].map(v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
    })""")
    assert min(contrast) >= 4.5, contrast
    # a full panel scrolls as a whole and never cuts the table
    assert page.evaluate("(n => n.scrollHeight <= n.clientHeight + 1)(document.querySelector('.pt-judgements-scroll'))")
    page.close()


def check_page_frame(browser, url):
    """Header and footer stay narrow, leave the editor whole and name publisher, imprint and licence."""
    for width, height in ((1280, 800), (360, 740)):
        page = browser.new_page(viewport={"width": width, "height": height})
        page.goto(url)
        page.locator("#pt-doc p").first.wait_for()
        # also with a wide typeface, since the page uses the one of the system
        page.evaluate("document.body.style.setProperty('--pt-sans', 'Verdana, \"DejaVu Sans\", sans-serif')")
        assert page.evaluate("document.querySelector('.site-header').offsetHeight") <= 40
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        links = page.evaluate("[...document.querySelectorAll('.site-footer a')].map(a => a.href)")
        assert "https://dhcraft.org/imprint/" in links and "https://creativecommons.org/licenses/by/4.0/" in links, links
        # the page policy lets the embedded mark through
        assert page.evaluate("document.querySelector('.site-footer img').naturalWidth") > 0
        page.close()


def check_tip_after_use(browser, url):
    """The tip of a used control does not cover the row below it, and comes back for the next visit."""
    page = browser.new_page(viewport={"width": 1280, "height": 800})
    page.goto(url)
    button, tip = page.locator('.pt-status-seg [data-status="offen"]'), page.locator(".pt-tooltip:visible")
    button.hover()
    tip.wait_for()
    button.click()
    page.wait_for_timeout(300)
    assert not tip.count()
    page.mouse.move(640, 500)
    button.hover()
    tip.wait_for()
    page.mouse.move(640, 500)
    button.focus()
    page.keyboard.press("Enter")
    page.wait_for_timeout(300)
    assert not tip.count()
    page.keyboard.press("Tab")
    page.keyboard.press("Shift+Tab")
    tip.wait_for()
    page.close()


def check_pointer(browser, url, wide=False):
    """A slow click, a passage dragged beyond the text and the focus after a control disappears."""
    page = browser.new_page()
    page.goto(url)
    page.locator("#pt-doc p").first.wait_for()
    if wide:
        page.evaluate("document.body.style.setProperty('--pt-sans', 'Verdana, \"DejaVu Sans\", sans-serif')")

    def press(selector):
        page.locator(selector).first.scroll_into_view_if_needed()
        box = page.locator(selector).first.bounding_box()
        page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        page.mouse.down()
        page.wait_for_timeout(80)
        page.mouse.up()

    # the explanation of the category closes with the next click and must not move its target away
    press('.pt-judgements [data-cat="kategorie_1"]')
    page.locator("#pt-cat-def:visible").wait_for()
    press(".pt-reason-chip")
    assert page.locator('.pt-reason-chip[aria-pressed="true"]').count() == 1
    last = page.locator("#pt-doc p").last
    last.click(click_count=3)
    page.locator("#pt-pinmenu:visible").wait_for()
    page.click('#pt-pinmenu [data-cat="kategorie_4"]')
    snippet = "__PRISMA_TEST__.getState && [...document.querySelectorAll('.pt-evid-snip')].map(e => e.textContent)"
    assert page.evaluate(snippet) == [last.inner_text()]
    page.click(".pt-evid-x")
    assert page.evaluate("document.activeElement.dataset.cat") == "kategorie_4"

    def drag():
        box = last.bounding_box()
        page.mouse.move(box["x"] + 4, box["y"] + 8)
        page.mouse.down()
        page.mouse.move(box["x"] + 60, box["y"] + box["height"] + 60, steps=5)
        page.mouse.up()

    drag()
    page.locator("#pt-pinmenu:visible").wait_for()
    page.click('#pt-pinmenu [data-cat="kategorie_4"]')
    # the passage outlasts its category, and marking it again assigns the category again
    for _ in range(2):
        page.click('.pt-judgements [data-cat="kategorie_4"]')
    assert page.get_attribute('.pt-judgements [data-cat="kategorie_4"]', "data-level") == "nein"
    drag()
    page.click('#pt-pinmenu [data-cat="kategorie_4"]')
    assert page.get_attribute('.pt-judgements [data-cat="kategorie_4"]', "data-level") == "teilweise"
    # dragged from an earlier paragraph into the next column, the passage ends with its paragraph
    box = page.locator("#pt-doc p").nth(1).bounding_box()
    page.mouse.move(box["x"] + 4, box["y"] + 8)
    page.mouse.down()
    page.mouse.move(1150, box["y"] + 8, steps=5)
    page.mouse.up()
    page.click('#pt-pinmenu [data-cat="kategorie_4"]')
    assert page.locator(".pt-evid-snip").count() == 2
    # two passages are removed at the same place, one after the other
    page.locator(".pt-evid-x").first.scroll_into_view_if_needed()
    spot = page.locator(".pt-evid-x").first.bounding_box()
    for left in (1, 0):
        page.mouse.click(spot["x"] + 8, spot["y"] + 8, delay=80)
        assert page.locator(".pt-evid-snip").count() == left
    page.click('.pt-judgements [data-cat="kategorie_1"]')
    assert "Entwurf" in page.locator(".pt-nav-m").first.inner_text()
    page.click("#pt-discard")
    assert "Entwurf" not in page.locator(".pt-nav-m").first.inner_text()
    page.close()


def check_pointer_wide(browser, url):
    check_pointer(browser, url, wide=True)


def check_plain_text(browser, scratch):
    """The page shows and quotes the wording of the project file, whatever signs it contains."""
    demo = json.loads(DEMO.read_text(encoding="utf-8"))
    blocks = ["# Lehrer*innen und Schüler*innen, 2*3*4, §§ 823 ff und `x` &amp; <b", "- kein\nListenpunkt", "---", "Fazit: gut", "---"]
    demo["reviews"] = []
    demo["papers"][0]["text"] = "\n\n".join(blocks)
    source, target = scratch / "plain.json", scratch / "plain.html"
    source.write_text("\ufeff" + json.dumps(demo), encoding="utf-8")
    build(source, target)
    page = browser.new_page()
    page.goto(target.as_uri())
    page.locator("#pt-doc p").first.wait_for()
    assert page.locator("#pt-doc p").evaluate_all("all => all.map(p => p.textContent)") == [b.replace("\n", " ") for b in blocks]
    select(page, 0, 2, 32)
    page.click('#pt-pinmenu [data-cat="kategorie_1"]')
    assert page.inner_text(".pt-evid-snip") == "Lehrer*innen und Schüler*innen"
    page.locator("#pt-doc .pt-annotation").first.wait_for()
    page.close()


def check_unknown_category(browser, url):
    """A category others never had is no answer of theirs, and one added later meets a loaded file."""
    (one, _), a_code, b_code = demo_case()
    page, = windows(browser, url, one)
    add_code(page, "Feldnotiz")
    for code in ("user_1", a_code, b_code):
        page.click(f'.pt-judgements [data-cat="{code}"]')
    page.click("#pt-record")
    with page.expect_download() as download:
        export(page, "Berta")
    data = json.loads(download.value.path().read_text(encoding="utf-8"))
    page.context.close()

    page, = windows(browser, url, one)
    load(page, data, "Nein, nur vergleichen")
    row = '.pt-judgements tr:has([data-cat="user_1"])'
    add_code(page, "Eigene")
    for code in (a_code, b_code, "user_1"):
        page.click(f'.pt-judgements [data-cat="{code}"]')
    page.click("#pt-record")
    assert page.locator(row + " td").inner_text().startswith("–")
    assert not page.locator(row + ".is-different").count()
    assert "uneinig" not in page.locator(".pt-nav-m").first.inner_text()
    add_code(page, "Feldnotiz")
    row = row.replace("user_1", "user_2")
    assert page.locator(row + " td").inner_text().startswith("ja")
    assert page.locator(row + ".is-different").count()
    page.context.close()


# Each group has its own browser, so the groups run side by side.
GROUPS = {
    "reading, coding and export of one project": (base,),
    "whole words, blind comparison, terms and the start of reading": (
        check_whole_words, check_disagreement, check_quick_terms, check_reading_start, check_large_counts,
        check_category_colours, check_tip_after_use, check_page_frame, check_plain_text),
    "windows and conflicts": (check_windows, check_conflict_keeps_one, check_conflict_is_not_saved, check_removal, check_held_key, check_pointer, check_pointer_wide, check_unknown_category),
    "typing, storage, earlier editors, new categories and the export for the bridge": (
        check_typing, check_full_storage, check_cleared_storage, check_earlier_editor, check_earlier_format, check_codes, check_export, check_own_file),
}


def run(name):
    with TemporaryDirectory() as scratch, sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        target = Path(scratch) / "demo.html"
        build(DEMO, target)
        for case in GROUPS[name]:
            case(browser, Path(scratch) if case in (check_reading_start, check_export, check_plain_text) else target.as_uri())
        browser.close()
    return name


if __name__ == "__main__":
    with ProcessPoolExecutor(len(GROUPS)) as pool:
        results = {name: pool.submit(run, name) for name in GROUPS}
    failed = [name for name, result in results.items() if result.exception()]
    for name, result in results.items():
        print("FAIL" if name in failed else "PASS", name)
        if name in failed:
            print_exception(result.exception())
    sys.exit(bool(failed))
