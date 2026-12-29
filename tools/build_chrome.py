#!/usr/bin/env python3
"""Build the Chrome extension from this repository:
    python3 tools/build_chrome.py
Writes dist/chrome/ (load unpacked in chrome://extensions) and dist/speedready-chrome-<version>.zip
(the Chrome Web Store upload), and the same extension for Firefox: dist/firefox/ and
dist/speedready-firefox-<version>.zip (addons.mozilla.org). Firefox runs the background script as an
event page instead of a service worker and needs an add-on id; nothing else differs. The reader is web/ itself, copied to app/, so every change to the web
reader ships in the extension on the next build. Extension pages allow no inline script, so the
reader's inline <script> becomes app/app.js, followed by bridge.js (the extension glue). Version =
the reader's version (index.html #v-num) + commit count, so every newer commit is a valid store update.
Needs rsvg-convert for the icons.
"""
import gzip, json, re, shutil, subprocess, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB, OUT = ROOT / 'web', ROOT / 'dist' / 'chrome'

html = (WEB / 'index.html').read_text()
app = re.search(r'<b id="v-num">([\d.]+)</b>', html).group(1)
commits = subprocess.check_output(['git', 'rev-list', '--count', 'HEAD'], cwd=ROOT, text=True).strip()
version = f'{app}.{commits}'

shutil.rmtree(OUT, ignore_errors=True)
shutil.copytree(ROOT / 'chrome', OUT)
shutil.copytree(WEB, OUT / 'app', ignore=shutil.ignore_patterns('sw.js', 'manifest.webmanifest', 'robots.txt', 'sitemap.xml'))
shutil.move(OUT / 'bridge.js', OUT / 'app' / 'bridge.js')
# The extensions collect no usage data, which is what their store listings say: the reader's analytics
# module ships with an empty key, so it is inert here and the project key is not in the package at all.
ph = OUT / 'app' / 'posthog.js'
assert ph.exists(), 'web/posthog.js is the reader\'s only analytics module; update build_chrome.py'
ph_text = ph.read_text()
assert "const KEY='phc_" in ph_text, 'the analytics key moved; update build_chrome.py'
ph.write_text(re.sub(r"const KEY='phc_[^']*'", "const KEY=''", ph_text))

inline = re.findall(r'<script>(.*?)</script>', html, re.S)
assert len(inline) == 1, 'expected exactly one inline <script> in web/index.html'
script = inline[0]
register = "if('serviceWorker'in navigator)addEventListener('load',()=>navigator.serviceWorker.register('sw.js').catch(()=>{}));\n"
assert register in script, 'service worker registration moved; update build_chrome.py'
# The extension ships its files, so no offline cache, and the two remote packs come from the packs host.
app_js = script.replace(register, '')
for before, after in (("Gender.load('genders-'+lang+'.json.gz')", "Gender.load(S.bundle.packs+'genders-'+lang+'.json.gz')"),
                      ("fetchJSON('catalog.json.gz')", "fetchJSON(S.bundle.packs+'catalog.json.gz')")):
    assert app_js.count(before) == 1, f'the reader changed; update build_chrome.py: {before}'
    app_js = app_js.replace(before, after)
(OUT / 'app' / 'app.js').write_text(app_js)
html = html.replace(f'<script>{script}</script>', '<script src="app.js"></script>\n<script src="bridge.js"></script>')
html = html.replace('<link rel="manifest" href="manifest.webmanifest">\n', '')
(OUT / 'app' / 'index.html').write_text(html)
# Noun genders (7 MB across ten languages) and the 3 MB book catalog stay out of the package: the extension
# fetches the one language a reader opens, and the catalog on first search, from the same packs host the
# dictionaries already come from, and the reader caches them. Both paths already fail soft (genders off,
# catalog says it could not load), so a reader with no network loses nothing else.
REMOTE = ('genders-', 'catalog.json.gz')
for name in REMOTE:
    for path in (OUT / 'app').glob(name + '*' if name.endswith('-') else name):
        path.unlink()
for name in REMOTE:
    assert not list((OUT / 'app').glob(name + '*' if name.endswith('-') else name)), name

# Firefox's add-on checker refuses JSON files this big; the dictionary already ships gzipped in
# web/, and an older plain export is compressed here so the extension package stays small either way.
bundle = json.loads((OUT / 'app' / 'bundle.json').read_text())
if not bundle['dict'].endswith('.gz'):
    dict_file = OUT / 'app' / bundle['dict']
    with open(dict_file, 'rb') as src, gzip.open(str(dict_file) + '.gz', 'wb', compresslevel=9, mtime=0) as dst: shutil.copyfileobj(src, dst)
    dict_file.unlink(); bundle['dict'] += '.gz'
    (OUT / 'app' / 'bundle.json').write_text(json.dumps(bundle, ensure_ascii=False, indent=2) + '\n')

(OUT / 'icons').mkdir()
for size in (16, 32, 48, 128):
    subprocess.run(['rsvg-convert', '-w', str(size), '-h', str(size), '-o', OUT / 'icons' / f'{size}.png', WEB / 'icon.svg'], check=True)
manifest = json.loads((OUT / 'manifest.json').read_text())
manifest['version'] = version
(OUT / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
for messages in (OUT / '_locales').glob('*/messages.json'):   # store limits: name 75, description 132
    m = json.loads(messages.read_text())
    assert len(m['extName']['message']) <= 75 and len(m['extDescription']['message']) <= 132, messages

FIREFOX = ROOT / 'dist' / 'firefox'
shutil.rmtree(FIREFOX, ignore_errors=True)
shutil.copytree(OUT, FIREFOX)
(FIREFOX / 'manifest.json').write_text(json.dumps({**manifest, 'background': {'scripts': ['background.js']},
    'browser_specific_settings': {'gecko': {'id': 'speedready@cyoren.github.io', 'strict_min_version': '140.0',
                                            'data_collection_permissions': {'required': ['none']}}, 'gecko_android': {'strict_min_version': '142.0'}}}, indent=2) + '\n')

# Safari (embedded in the iOS app, ios/project.yml): Apple caps the name at 40 and the description at 112 characters.
SAFARI_TEXT = {
    'en': ('Speedready: Speed Reader', 'Read web pages faster with a moving pacer or one word at a time, with translations over each word.'),
    'de': ('Speedready: Schnell lesen', 'Lies Webseiten schneller, mit Leitstrich oder Wort für Wort, mit Übersetzungen über den Wörtern.'),
    'es': ('Speedready: Lectura rápida', 'Lee páginas web más rápido, con una guía o palabra por palabra, y la traducción sobre cada palabra.'),
    'fr': ('Speedready: Lecture rapide', 'Lis les pages web plus vite, avec un guide ou un mot à la fois, et la traduction au-dessus des mots.'),
    'it': ('Speedready: Lettura veloce', 'Leggi le pagine web più in fretta, con una guida o una parola alla volta, e la traduzione sopra.'),
    'nl': ('Speedready: Snellezen', 'Lees webpagina’s sneller, met een markering of woord voor woord, en vertalingen boven de woorden.'),
    'pl': ('Speedready: Szybkie czytanie', 'Czytaj strony szybciej, ze wskaźnikiem albo słowo po słowie, z tłumaczeniem nad słowami.'),
    'pt_BR': ('Speedready: Leitura dinâmica', 'Leia páginas mais rápido, com um guia ou uma palavra por vez, e a tradução sobre as palavras.'),
    'ru': ('Speedready: Быстрое чтение', 'Читайте веб-страницы быстрее: с подсветкой или по одному слову, с переводом над словами.'),
    'sv': ('Speedready: Snabbläsning', 'Läs webbsidor snabbare, med en markering eller ett ord i taget, och översättningar ovanför orden.'),
}
SAFARI = ROOT / 'dist' / 'safari'
shutil.rmtree(SAFARI, ignore_errors=True)
shutil.copytree(OUT, SAFARI)
for messages in (SAFARI / '_locales').glob('*/messages.json'):
    name, desc = SAFARI_TEXT[messages.parent.name]
    assert len(name) <= 40 and len(desc) <= 112, messages
    m = json.loads(messages.read_text())
    m['safariName'], m['safariDescription'] = {'message': name}, {'message': desc}
    messages.write_text(json.dumps(m, ensure_ascii=False, indent=1) + '\n')
(SAFARI / 'manifest.json').write_text(json.dumps({**manifest, 'name': '__MSG_safariName__', 'description': '__MSG_safariDescription__'}, indent=2) + '\n')

for name, folder in (('chrome', OUT), ('firefox', FIREFOX), ('safari', SAFARI)):
    archive = ROOT / 'dist' / f'speedready-{name}-{version}.zip'
    with zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED) as z:
        for f in sorted(folder.rglob('*')):
            if f.is_file(): z.write(f, f.relative_to(folder))
    print(f'{folder}\n{archive} ({archive.stat().st_size // 1024} KB)')
