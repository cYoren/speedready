# AGENTS.md

Speedready: pacer and RSVP reader for epub/txt, GTK4 desktop plus a shared
web reader shipped to Android, iOS and browser extensions. Dictionary packs
live in the separate `cYoren/speedready-packs` repo; this repo owns the app.

## Docs index

Entry points point here and at `docs/README.md`, never at a dated snapshot,
audit or handoff. A doc with no status header, date or row in an index is
unverified: check it against code before citing it.

Precedence when docs disagree: code and version files > current runbook >
decision doc > plan, audit, handoff or TODO snapshot.

| Doc | Status | Owns |
|---|---|---|
| `README.md` | current | User-facing behaviour, install, keys, checks |
| `docs/README.md` | current | Index of `docs/` and archive |
| `TODO.md` | current, open actions | Owner-dependent release decisions still open, with expiry |
| `docs/STORE-LINKS.md` | current | Store status and store URLs, the single owner |
| `docs/bundle-decision.md` | current, open decision | Measured APK bundle options, dated measurements |
| `docs/archive/audit-2026-11-04.md` | archived | Historical audit snapshot, owns no current fact |
| `DATA-LICENSES.md` | current | Upstream data licences and attribution |
| `CONTRIBUTING.md` | current | Contribution licensing and sign-off |
| `android/README.md` | current | Android build and layout |
| `packaging/submission/README.md` | current runbook | Store submission steps, version examples dated |
| `packaging/submission/fdroid-mr-body.md` | sendable template | Text pasted verbatim into the F-Droid merge request |
| `store/chrome/listing.md` | store copy | Chrome Web Store listing text |

## Canonical owners

- App version: `android/app/build.gradle` (`versionName`, `versionCode`) and
  the release tag. Docs never copy a version as current truth; examples use
  `v<version>` or name the dated release they measured. `chrome/manifest.json`
  carries a placeholder version stamped by the extension build.
- Shipped language pair and pack endpoint: `web/bundle.json`, nowhere else.
- Licence grant: `LICENSE` (AGPL-3.0). `DATA-LICENSES.md` owns data terms
  only and must not restate the application licence from memory.
- Store status and URLs: `docs/STORE-LINKS.md`. Listing copy, popup strings
  and README repeat at most a subset and change in the same commit when a
  store goes live, per the rule in that file.
- Open release actions: `TODO.md`. When an item closes, delete it there in
  the same PR; completed evidence lives in git history and tags.
- Generated data, never hand-edit: `web/dict-*.json.gz` and starter books from
  `tools/export_web.py`, `web/genders-*.json.gz` from `tools/build_genders.py`
  and `tools/build_genders_more.py`, `web/catalog.json.gz` from
  `tools/build_catalog.py`, gloss packs from `tools/release_packs.py`
  (published to the packs release and the speedready-packs repo). Fix the
  generator or its input, not the output.
- Sendable and store-facing copy is not guidance and gets no visible status
  header: `packaging/submission/fdroid-mr-body.md`, `store/chrome/listing.md`
  and `fastlane/metadata/` text and changelogs. They carry at most an HTML
  comment header where the format allows it; fastlane text files carry none.

## Docs write rules

- New doc: add its row to the index above (and `docs/README.md` if it lives
  in `docs/`) in the same PR, with a status header (current, superseded,
  archived or historical, plus last verified, superseded-by where relevant,
  and its source of truth), an owner, and a supersedes or expiry line.
  Public-facing docs carry the header as an HTML comment.
- No new top-level doc when an owner above already covers the topic. Extend
  the owner instead.
- Snapshots (audit, plan, handoff, status report) are born historical: date
  in the name or header, filed under `docs/archive/` with a banner and a
  pointer stub at any old path, never linked from README as current truth.
- Never copy a version, count, price, size or live store claim into prose.
  Point at the owner named above, or date the measurement and say what it
  was measured on.
- Fix or flag a wrong doc in the PR that found it; do not leave a known
  stale claim for a later cleanup.
- Generated output is stamped or declared by its generator and never
  hand-edited, including to fix docs.
