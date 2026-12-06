<!--
  LiraTek release notes — UNRELEASED (CLAUDE.md rule 30)

  Add ONE line per user-visible change, in the same change that makes it.
  - Group under "## <emoji> Area" headings (POS, Transactions, Profits, Suppliers / OMT, MTC / Alfa, …).
  - Write for shop owners and cashiers: what they now see or can do, and where. No ticket ids,
    no code terms. Say "web app" / "desktop app" when only one is affected.
  - Only what was really built; a fix for new entries says "from now on".
  - Tests, docs, CI and refactors with no behaviour change get no line.

  Highlights (owner decisions 2026-10-03; since 2026-10-18 REQUIRED for every new or visibly
  changed UI — page, panel, window, button or field — with a screenshot, CLAUDE.md rule 30):
  put ONE "## ✨ Highlights" section at the very TOP of the file, above the grouped headings,
  one item per UI change, each written as:

    ### <Title>
    <One short paragraph.>
    ![<alt text>](whats-new/<version>/<file>.png)

  The image line is optional, but when present the file must already exist at
  frontend/public/whats-new/<version>/<file>.png — `node scripts/build-release-notes.cjs --check`
  FAILS the build if it's missing, or if the path isn't a plain relative whats-new/... path (no
  http(s)/data: URL, no ".." escape). Everything after the Highlights section is the normal
  grouped bullet list, unaffected by it. Highlight images must be .png (only PNG is supported) and
  ALWAYS LANDSCAPE (height smaller than width) — the card shows the whole image at card width, and
  the same --check FAILS, naming the file, on a portrait or square image. The in-app "What's new" renders Highlights as cards up
  top (with a "See all changes" toggle for the grouped list below); the WhatsApp copy
  (`yarn release-notes:whatsapp ...`) drops the images and turns each item into
  "• *Title*: sentence". A release with no Highlights section needs none of this — it renders
  exactly as before.

  `yarn release` moves everything below this comment into docs/release-notes/vX.Y.Z.md. That file
  becomes the GitHub release body (shown by the desktop updater) and the in-app "What's new".
  WhatsApp copy: `yarn release-notes:whatsapp unreleased` (or a version).
-->

## ✨ Highlights

### Support access

On the web app, **Settings → Support Access** shows whether LiraTek support can look at your shop's data to help you, and until which date. Support can only look, never change anything. Click **Switch off** to end it at once; LiraTek has to turn it on again before support can look another time.
![Settings, Support Access: "Support access on until Jan 5, 2027 · last used just now" with a red Switch off button](whats-new/1.36.0/support-access.png)

## ⚙️ Settings

- Web app: Settings → Support Access shows whether LiraTek support can read your shop's data and until when, and admins can switch it off at any time.

## 🧾 Transactions

- Web app: the Audit Log on Audit & Transactions lists support access in plain words — when it was turned on, extended, ended or switched off, and each day LiraTek support looked at your data. You can also pick these in the Action filter.

## 🧮 Checkpoint

- The Checkpoint window no longer crashes for shops with a Loto drawer.
