#!/usr/bin/env python3
"""Derive web/sw.js's cache name from the content of web/, so an update can never keep serving
files from an older build. Run after changing anything in web/:
    python3 tools/stamp_sw.py
    python3 tools/stamp_sw.py --check   # exits 1 when sw.js is stale; a test runs this too
The CACHE line itself is left out of the hash, so stamping is idempotent. sw.js is excluded only
as a file name; its code (without the CACHE line) is part of the hash."""
import hashlib,re,sys
from pathlib import Path

ROOT=Path(__file__).resolve().parent.parent
WEB=ROOT/'web'
SW=WEB/'sw.js'
LINE=re.compile(r"^const CACHE='speedready-[0-9a-f]+';",re.M)

def content_hash():
    h=hashlib.sha256()
    for p in sorted(x for x in WEB.rglob('*') if x.is_file()):
        rel=p.relative_to(WEB).as_posix()
        data=p.read_bytes()
        if p==SW:
            # fixed placeholder for the CACHE line so the current stamp never affects the hash
            data=LINE.sub("const CACHE='speedready-x';",data.decode()).encode()
        h.update(rel.encode()+b'\0'+data+b'\0')
    return h.hexdigest()[:12]

def expected_sw(text,stamp):
    if not LINE.search(text):raise SystemExit('web/sw.js has no const CACHE= line')
    return LINE.sub(f"const CACHE='speedready-{stamp}';",text,count=1)

def main():
    check='--check' in sys.argv
    text=SW.read_text()
    stamp=content_hash()
    if check:
        current=LINE.search(text)
        want=f"const CACHE='speedready-{stamp}';"
        if not current or current.group(0)!=want:
            print(f'web/sw.js cache name is stale; run: python3 tools/stamp_sw.py',file=sys.stderr)
            return 1
        print(f'sw cache name ok: speedready-{stamp}')
        return 0
    SW.write_text(expected_sw(text,stamp))
    print(f'wrote speedready-{stamp} to web/sw.js')
    return 0

if __name__=='__main__':sys.exit(main())
