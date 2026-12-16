# Jarvis Capture (mobile receipt capture PWA)

A small static, installable web app for the phone. Snap a receipt (or pick photos /
PDFs), optionally say which card paid and add a note, and it uploads the file to a
Google Drive inbox folder. The Jarvis Mac app picks receipts up from Drive, reads
them, and writes a status back that the phone shows in its **Recent** list.

- Vanilla HTML/CSS/JS ES modules. No build step, no npm dependencies.
- Works offline: captures are queued in IndexedDB and upload when there is network
  and a valid sign-in.
- Google sign-in via Google Identity Services, scope `https://www.googleapis.com/auth/drive.file`
  only (the app can only see files it created).

## Layout

| Path | What |
|---|---|
| `index.html`, `styles.css`, `app.js` | UI (phone-first, light/dark) |
| `config.js` | OAuth web client id, auth mode |
| `js/auth.js` | GIS token client (+ optional redirect flow), token in `sessionStorage` |
| `js/drive.js` | Drive REST calls via `fetch` |
| `js/store.js` | IndexedDB queue store |
| `js/queue-runner.js` | Queue drain logic (I/O injected; tested in Node) |
| `js/uploader.js` | Wires the runner to IndexedDB, Drive, Web Locks, timers |
| `js/imageproc.js` | Canvas downscale + JPEG encode |
| `lib/*.js` | Pure logic (no DOM): metadata, multipart, queue states, status labels, image math, cards, OAuth helpers |
| `sw.js` | Service worker (cache-first shell, network-only Google) |
| `manifest.webmanifest`, `icons/` | Install metadata + icons (SVG, PNG 180/192/512) |
| `tests/*.test.mjs` | `node:test` suites |

## Drive contract (the Mac side is built against this)

**Inbox folder**

- name `Jarvis Receipts Inbox`, mimeType `application/vnd.google-apps.folder`,
  appProperties `{jarvisInbox: "receipts"}`.
- Found with
  `q = mimeType='application/vnd.google-apps.folder' and trashed=false and appProperties has { key='jarvisInbox' and value='receipts' }`
  (ordered by `createdTime`, oldest wins if two devices ever created one each).
  If none exists it is created in My Drive root. The id is cached in `localStorage`
  and re-found if it 404s or is trashed.

**One file per capture**, created in that folder:

- name `receipt-YYYYMMDD-HHMMSS-<6 char id>.jpg` (phone's **local** time; the 6-char
  id is the first 6 hex digits of the captureID). PDFs keep the same pattern with a
  `.pdf` extension.
- mimeType `image/jpeg` (photos are re-encoded: long edge ≤ 2000 px, quality 0.85,
  EXIF orientation applied) or `application/pdf` (picked PDFs pass through
  unchanged, max 20 MB).
- appProperties (each key + value ≤ 124 bytes UTF-8, enforced in `lib/metadata.js`):
  - `jarvisSource: "mobile"` — always
  - `jarvisCaptureID: <uuid>` — client-generated v4 UUID (lowercase), stable across
    retries; used for dedup
  - `jarvisCapturedAt: <ISO 8601 UTC, seconds precision>` — e.g. `2026-11-30T14:03:05Z`
  - `jarvisCard: <card id>` — **only** when the user chose a card (an id from the
    cards file below); omitted for "Detect from receipt"
- `description`: the user's free-text note, trimmed, max 500 characters (omitted when
  empty). The note is never in appProperties.
- Before uploading a queued item the phone runs
  `q = appProperties has { key='jarvisCaptureID' and value='<id>' } and trashed=false`;
  if a file exists it marks the item uploaded instead of uploading again.

**Cards file (written by the Mac app)**

The app ships with no cards, so this public code never names them. Jarvis keeps
the list in the user's own Drive instead:

- name `Jarvis cards.json`, mimeType `application/json`, inside the inbox folder,
  appProperties `{jarvisInbox: "cards", jarvisCardsHash: <16 hex chars>}` (the hash
  lets Jarvis rewrite the file only when a card changes).
- content `{"version": 1, "cards": [{"id": "…", "name": "…", "color": "blue"}]}` —
  id, display name and chip color only (no card numbers). Colors: `gray`, `blue`,
  `teal`, `green`, `purple`, `pink`, `red`, `brown`, `indigo` (anything else shows gray).
- Jarvis writes it only into inbox folders that already exist; the phone creates
  the inbox folder right after sign-in, so the cards arrive on Jarvis's next check.
- The phone finds it with
  `q = appProperties has { key='jarvisInbox' and value='cards' } and trashed=false`
  (`orderBy=modifiedTime desc`, first wins), reads it on every Recent refresh, and
  keeps the last good list in `localStorage` for offline use. A missing or
  unreadable file keeps the previous list; until one has been read, only
  "Detect from receipt" is offered.

**Written back by the Mac app**

- appProperties `jarvisStatus`: `processing` | `read` | `failed`, and `jarvisSummary`
  (short text such as `Starbucks · USD 5.40`). The Mac app may move the file into a
  subfolder.
- The phone's Recent list therefore queries by source, not by folder:
  `q = appProperties has { key='jarvisSource' and value='mobile' } and trashed=false`,
  `orderBy=createdTime desc`, `pageSize=20`.
- Labels shown on the phone:

  | appProperties | Label |
  |---|---|
  | no `jarvisStatus` (or an unknown value) | Uploaded — waiting for Jarvis |
  | `jarvisStatus=processing` | Jarvis is reading it… |
  | `jarvisStatus=read` | Read: `<jarvisSummary>` (just "Read" if no summary) |
  | `jarvisStatus=failed` | Jarvis couldn't read it |

**Notes for the Mac side**

- appProperties are private to the Google Cloud **project** that wrote them, and
  `drive.file` only grants access to files created by the same project. That is why
  the web client must live in the same Cloud project as the Jarvis macOS client —
  otherwise the Mac app cannot see these files or their appProperties.
- Uploads use `uploadType=multipart` with
  `fields=id,name,appProperties,createdTime`. Files over 5 MB (only possible for
  PDFs) use a single-request `uploadType=resumable` upload instead (Drive documents
  multipart for ≤ 5 MB); the resulting file and metadata are identical.
- Drive's query index can lag a few seconds; dedup by `jarvisCaptureID` on the Mac
  side as well if you ever see the same captureID twice.

## How the app behaves

- **Sign-in**: the token and its expiry live in `sessionStorage` (tokens last about
  an hour). A sign-in window is only ever opened from a tap on the sign-in button.
  When the token is missing or expired, queued uploads wait and the button reads
  **Sign in to upload N pending**. A 401 from Drive clears the token and shows the
  button again; it does not count as a failed attempt. While signed out the page
  shows nothing from the account: **Paid with** offers only Detect, and the Recent
  list shows only captures still waiting on the phone. The cached cards and Drive
  list stay on the phone and appear again after sign-in.
- **Queue**: items go `queued → uploading → uploaded | failed`. The queue runs on app
  open, on `online`, when the app becomes visible, after each capture and after
  sign-in. Transient failures (network, 408, 429, 5xx, rate-limit 403s) back off
  exponentially from 5 s up to 5 min; after 8 failed attempts the item is marked
  failed with **Retry** / **Discard** buttons. Permanent errors (400, other 403s
  such as a full Drive) fail immediately. Uploaded items are removed from
  IndexedDB; the last 20 uploaded captureIDs are remembered in `localStorage` for the
  Recent list.
- **No double uploads**: one drain at a time (in-page flag + Web Locks across tabs),
  a stable captureID per item, the dedup query before every upload, and an item is
  deleted locally only after Drive confirms the file.
- **Cards** come from Jarvis's cards file in Drive (cached in `localStorage`). The
  card choice is remembered in `localStorage`; the note is cleared after each
  capture.

## Deploying

1. **OAuth client.** In the **same Google Cloud project as the Jarvis macOS OAuth
   client**, go to *APIs & Services → Credentials → Create credentials → OAuth client
   ID*, type **Web application**. Under *Authorized JavaScript origins* add your
   GitHub Pages origin, e.g. `https://<user>.github.io` (origin only, no path).
   The Drive API is already enabled in that project for the Mac app; if not, enable
   it. The consent screen needs the `.../auth/drive.file` scope.
   *iPhone home-screen app:* with `authMode: 'auto'` (default) the installed iOS app
   uses a same-window redirect instead of a popup, because popups often never return
   to a home-screen app. For that, also add the app URL as an *Authorized redirect
   URI*, exactly e.g. `https://<user>.github.io/<repo>/` (with the trailing slash).
2. **Config.** Put the client id in `config.js` (`clientId: '….apps.googleusercontent.com'`).
   Until then the app shows a "Setup needed" banner and only queues captures locally.
3. **Host** this folder on GitHub Pages (or any static HTTPS host). Every time you
   deploy a change (including `config.js`), bump `CACHE_VERSION` in `sw.js` so
   installed copies pick it up. On the phone, open the URL and use *Share → Add to
   Home Screen* (iOS Safari) or *Install app* (Android Chrome).
4. **Workspace policy.** A Google Workspace admin may block consent for an
   unverified third-party app. If sign-in with the work account shows "access
   blocked" / "admin approval required", use a personal Google account instead — the
   Jarvis Mac app must then read the same personal account's Drive. Keep the app in
   *Testing* publishing status and add the account as a test user to avoid the
   verification requirement.

## Testing

Unit tests (Node 22+; no install needed):

```sh
cd Jarvis/MobileCapture
node --test tests/
```

(`node --test` with no arguments works too.) The suites cover the 124-byte rule with
multi-byte text, note trimming/limits, query escaping, file names around midnight,
downscale math, backoff/attempt limits, error classification, status labels,
multipart framing, the queue runner's no-double-upload behaviour (with fake Drive and
IndexedDB), the service worker caching rules, and structure checks (lib purity,
every module precached, drive.file-only scope).

Local testing in a browser:

```sh
cd Jarvis/MobileCapture
python3 -m http.server 8000
```

Open `http://localhost:8000`. To sign in locally, add `http://localhost:8000` as an
Authorized JavaScript origin on the web client (and `http://localhost:8000/` as a
redirect URI if you test `authMode: 'redirect'`). Service workers, camera input and
GIS all work on `localhost` without HTTPS. To test on a real phone you need HTTPS
(e.g. deploy to GitHub Pages) — a LAN IP over plain HTTP is not a secure context.
