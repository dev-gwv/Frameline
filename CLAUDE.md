# Working in Frameline

Frameline is a Kamero-style event photo gallery for Indian wedding and event studios: the studio uploads, guests
open a link (+ PIN), browse, download and buy. It is also **Studio AutoPilot's gallery add-on** (the studio CRM at
studioautopilot.in, repo dev-gwv/platform, local `E:\BuildOurs\IPC Studios CRM`), joined by sign-in and links,
never merged. Billing stays Frameline's own (its wallet and plans), with one exception: **Studio AutoPilot's Pro and
Studio Max plans and its trial cover Google Drive imports and the galleries made from them**, up to a number of
photos kept (owner, 17 Nov; see "Studio AutoPilot's cover" below). **That is all they cover** (owner, 31 Dec): storage
here needs a Frameline plan bought separately (see "Drive only" below). **Buying is a conversation**: the Plan page's buy
buttons are **WhatsApp us** (`pages/plan/talkToUs.ts`, SUPPORT_WHATSAPP else 91 91091 92065), the team sets it up.

Read this before changing anything. When the owner gives a standing instruction, add it here.

## Layout and commands

pnpm 8 monorepo (turbo). On the owner's Windows PC, put pnpm first: `$env:Path = "$env:APPDATA\npm;C:\Program Files\nodejs;" + $env:Path`.

| Path | What |
|---|---|
| `apps/api` | Cloudflare Worker (Hono + zod-openapi), D1 (drizzle), R2, KV, Queues, Vectorize, Durable Objects. `/v1/*` |
| `apps/admin` | Studio app (Vite + React), Cloudflare Pages `frameline-admin.pages.dev` |
| `apps/gallery` | Guest gallery (Vite + React), `frameline-gallery.pages.dev` |
| `apps/site` | Public landing page: plain HTML, no build (`index.html`, `img/`, `_headers`), Pages `frameline-site.pages.dev`. Its prices mirror `PLANS` in packages/shared/src/seed.ts and its claims must stay true (no AI face search or selling while those are off): change both together |
| `apps/processor` | Node service for the VPS: face detection (YuNet) + embeddings (SFace), EXIF, download renditions, watermark burn-in |
| `apps/mobile` | Expo app, **paused** (CI typechecks it as advisory only) |
| `packages/shared` | Types, the in-browser **mock API** (sample data, `api.ts`), the HTTP client (`http.ts`), rules, help guides |
| `packages/ui`, `packages/faces` | UI kit; face math shared by processor and (later) the browser |

**The gate before every push** (what CI runs):
```
pnpm turbo run typecheck --filter=!@frameline/mobile
pnpm --filter @frameline/api test        # ~230 tests, vitest-pool-workers
cd apps/processor; pnpm typecheck; node --test test/*.test.ts
```
**Push straight to `master`** after the gate passes (the owner's rule; no branches or PRs). CI then deploys
(`.github/workflows/deploy.yml`): D1 migrations (`wrangler d1 migrations apply --remote`), the Worker, both Pages
sites. Check what is live: `https://frameline-api.dev-d9b.workers.dev/v1/meta` (`build` = commit sha, `features.ai`).

Migrations are drizzle-generated: edit `apps/api/src/db/schema.ts`, then `pnpm db:generate --name <name>` in
`apps/api` (keeps `migrations/meta` snapshots right). Hand-append data fixes to the generated SQL after a
`--> statement-breakpoint`.

Sample data: run admin/gallery without `VITE_API_URL` and they use the mock API (demo studio "Northlight",
sample sign-in = Continue with Google, code 123456). Production builds refuse to run on sample data.

## Hard-won gotchas

- **Files have CRLF line endings.** Scripted find-and-replace must match `\r\n`; the Edit tool copes.
- **Scripted edits lose backslashes.** Three times a `\s`, `\W` or `\/` vanished when an edit went through a
  shell heredoc or a JS string (`/^s*/`, `split(/W+/)`). Prefer the Edit tool for regex lines and re-read them.
- **The processor runs on Node's type stripping**: no TypeScript parameter properties (`constructor(readonly x)`),
  no enums. The API is bundled by wrangler and may use them.
- **Refresh tokens rotate.** A saved browser session (Playwright `storageState`) must be re-saved after every run,
  or the next run is signed out "for safety" (reuse detection).
- **Never pipe a secret into `wrangler secret put` from PowerShell**: it appends `\r\n` and wrangler keeps the
  `\r` (Gmail then answered 535 bad credentials). Use bash `printf %s '…' | node node_modules/wrangler/bin/wrangler.js
  secret put NAME --env production`. See a Worker's errors with `wrangler tail --env production`.
- **Smart App Control** on the owner's PC (since 19 Oct 2026) blocks `git.exe`; node works. If git fails with "An
  Application Control policy has blocked this file", the owner has to switch Smart App Control off (Windows
  Security → App & browser control) or git must run elsewhere.
- **Limits (22 Dec audit)**: uploads have their own limit (900/min per user), apart from the 120/min write limit. PIN
  tries count per device + network; IPv6 addresses count as their /64 (`clientNet`). Emails to one address are
  limited (`services/mail-limits.ts`). Single-use tokens are spent in the rate-limiter Durable Object, not KV.
- **An expired guest token still says who the guest is** (`GuestClaims.expired`): it opens nothing on a PIN gallery,
  but the next PIN or sign-up keeps the same guest. Clients keep it; only `invalid_guest_token` clears it.
- **D1 lists**: use `inIds()` (`lib/sql.ts`, json_each), never `inArray` with a list a user can grow (100-parameter
  limit). Change one setting with `jsonSet`, so two people saving at once don't undo each other.
- **Copies of a photo** (`copied_from`) always point at the first original (migration 0019); hiding hides them too.
- **Both GitHub repos are public** (checked 17 Oct: dev-gwv/Frameline and dev-gwv/platform). No secret is in code or
  history; keep it that way: every key is a Cloudflare secret (`wrangler secret put NAME --env production`),
  never a file. The owner was asked to make both private.

## Studio AutoPilot integration (docs/STUDIO_AUTOPILOT.md has the detail)

- Shared secret: `STUDIOAUTOPILOT_SECRET` here = `FRAMELINE_SECRET` on the Studio AutoPilot VPS. HS256 tokens,
  single-use (jti spent in KV), at most 5 minutes.
- In: `GET /integrations/studioautopilot/sso` (Open gallery), `POST .../events` (Create gallery, idempotent per
  project), `GET .../events/:projectId`, `GET .../events` (all the company's galleries), `GET .../studio` (linked?,
  plan, wallet, photos used). People are matched by Studio AutoPilot id, by email only when `email_verified`.
  Only the company owner sets the studio up; others join as editors.
- Out: `services/partner-notify.ts` queues a "gallery changed" notice in KV (`sa-out:<event>`) on uploads, PIN and
  settings changes; the minute cron sends one per gallery to `STUDIOAUTOPILOT_WEBHOOK_URL`
  (`https://api.studioautopilot.in/webhooks/frameline`), photos after 2 quiet minutes. It says only which project;
  Studio AutoPilot reads the gallery back. Studio AutoPilot keeps a cached row (`project_galleries`, its 0261/0264)
  and rings "N photos are in the … gallery".
- Galleries made from Studio AutoPilot: private-family preset with face privacy **off** and downloads **all**.
- **Google Drive through Studio AutoPilot** (30 Oct): `GET .../studio` carries `drive` (available, importAvailable,
  connected, needsReconnect, email, defaultForNewEvents, settingsPath); each gallery carries `originalsIn` and
  `importPath` (`/events/:id?modal=import`); `POST .../events` takes `originalsIn` (409 `drive_not_connected` when
  Drive isn't connected). Studio AutoPilot never rebuilds Drive: its buttons sign the person in (`sso` `to`) at the
  import window or `/settings/drive`.

- **Studio AutoPilot's cover** (17 Nov, migration 0018, `services/sa-cover.ts`): every token Studio AutoPilot signs
  carries `cover` = `{plan, until, photos}` (Pro 25,000, Studio Max 75,000, its trial 3,000, plus add-ons the team
  gives) or `null` (Starter: nothing); absent = an older sender, the saved cover stands. `claimsFrom` saves it on
  the studio (`studios.sa_cover_*`); `POST .../cover` exists so Give plan there can push it at once. While the cover
  is active a Drive import (`startImport`, `drive_imports.covered`, `photos.covered`) counts photos **kept**
  against it (deleting frees room), one per photo, and never touches `photosUsed` or Frameline's trial; full is
  402 `cover_full` with words that say WhatsApp. An ended or null cover then adds nothing (before: Frameline's quota). `GET .../studio` and `/v1/studio/usage` (`saCover`) report
  it; the Plan page shows it with **Ask for more photos**.
- **Drive only** (owner, 31 Dec; `services/storage-plan.ts`): a studio linked to Studio AutoPilot without a running
  Frameline plan keeps full-size photos in its own Drive; we keep the 2048 px copy. **Google Drive import is the only way
  in** (owner, 1 Jan 2027: "dont give the storage option and upload from computer option"): uploads from a computer are refused in
  every gallery, older ones too (402 `storage_plan`), guest uploads are off (existing ones stay visible), no cover = no new photos (402
  `cover_none`), storage here = 402 `storage_plan`. `Usage.storage` ('drive') drives the studio app
  (`useDriveOnly`, `DriveFirst.tsx`); `drive.only` tells Studio AutoPilot. The team gives or takes back a Frameline
  plan from Studio AutoPilot's Studio Access Manager (`POST .../plan`). Studios that joined Frameline directly are
  untouched. **Switch: wrangler var `SA_DRIVE_ONLY`, "on" since 1 Jan 2027.**
- **Drive galleries and storage galleries never mix** (owner, 1 Jan 2027: "keep the import drive feature seperate and
  standalone ... from the normal storage"; migration 0021, `services/gallery-kind.ts`). `events.photos_from`: `drive` =
  photos from Google Drive only (original stays there, 2048 px copy here, one photo each on the plan, no guest uploads);
  `computer` = uploads only. Null = made before the split (takes both, leave it), or undecided: its first photos decide
  (Studio AutoPilot's Create gallery without a choice). Refusals 409 `drive_gallery`, `storage_gallery`; the kind changes only
  while empty (`PUT /events/:id/photos-from`). Drive-only studios always get `drive`. Studio app: **Drive galleries**
  (`/drive`) beside Events, `lib/gallery-kind.ts` (`useGalleryKind`) decides which buttons show, and the wrong `?modal=` opens
  the right window. Studio AutoPilot sends and reads `photosFrom`.
- **Limits and risky steps are dialogs, never a dead end or a bare toast** (owner, 1 Jan 2027: "proper dialog boxes and prompts
  in the site where they are needed"). Not in the plan: `ask(kind)` (`apps/admin/src/lib/ask.ts`, shown by `layout/LimitDialog.tsx`;
  server refusals land there through `askForError` in `useAction`). "Are you sure?": `await confirmFirst({...})` (`lib/confirm.ts`):
  archive, trash, delete album, several photos at once, stop an import, close with photos picked, change the kind, sign out while
  uploading. Undo toasts stay. Never give our costs or the cover numbers as the reason.
- **Every press on WhatsApp us is kept** (owner, 1 Jan 2027: "Yes, record them"): `useTalkToUs` / `useRecordInterest` (`pages/plan/talkToUs.ts`)
  → `POST /v1/studio/interest` → an `audit_log` row `interest.whatsapp` (`{want, page}`). Studio AutoPilot's server reads every studio's with
  `GET .../interest` and shows one call list for both apps at its Platform → Usage. New "ask the team" buttons go through those hooks. The
  landing page's WhatsApp links are not counted (nobody is signed in there).
- **An imported original is here only while it is processed** (31 Dec, on whatever the switch says): `storage: drive` +
  `source: drive` photos are copied to R2, faces found in the full-size file, then the original and the 3072 copy are
  deleted (`dropStaged`; `sweepStaged` daily for the leftovers). Imports before that keep their copy.
- **Frameline inside Studio AutoPilot** (4 Nov): Projects → **Gallery app** (`/galleries/app` there) frames the
  studio site, signed in by a fresh `sso` link each load (its `POST /galleries/app/open`, projects edit, any `to`
  path). Works because the admin keeps its session in the frame's own (partitioned) localStorage, not cookies.
  `apps/admin/src/lib/embed.ts`: `embedded`, `tellParent` (`ready`, `route`, `open`, `signed-out`), `openOutside`.
  Google won't run in a frame, so inside it: Drive connect and the Drive picker ask Studio AutoPilot to open that
  page in a signed-in tab (`open`); /login shows "Signing you in again" and asks for a fresh link (`signed-out`);
  no Sign out. Studio site `_headers` frame-ancestors = self + studioautopilot.in; Studio AutoPilot's `frame-src`
  lists `frameline-api.dev-d9b.workers.dev` and `frameline-admin.pages.dev` (**change both on a new domain**).

## Switches

- `AI_FEATURES` (wrangler var, production **"on"** since 27 Dec, the owner): `lib/features.ts`. While off, guests
  get `withoutAi()` settings (no selfie search, no face privacy, "own" downloads become "all"); stored settings are
  untouched. `GET /v1/meta` → `features.ai`; admin and gallery read it at run time (`useServerFeatures`) and hide
  face controls, the full-access PIN and selfie wording. Turning on: deploy the processor, set `PROCESSOR_URL` /
  `PROCESSOR_TOKEN`, set the var to "on".
- Payments: `GET /v1/meta` `features.payments` is true only with Razorpay keys (or simulated in dev/test). Off:
  admin hides selling, payouts, card/UPI and client renewal links; `effectiveSettings` turns `storeEnabled` off for
  guests. `features.seller` comes from `SELLER_*` vars; without it there are no invoice downloads.
- `FEATURES` (`packages/shared/src/features.ts`, compile time): aiEnhance, cameraSync, broadcasts,
  website, guestNotify, reminderEmails are all **off** (they were simulated, or nothing sends them). Help guides
  carry `needs` and are hidden for switched-off features.
- Google Drive (`/v1/meta` `features.drive`, `features.driveImport`): on only with GOOGLE_CLIENT_ID/SECRET +
  `DRIVE_TOKEN_KEY` (+ `GOOGLE_PICKER_API_KEY` for imports). Off: Settings → Google Drive, the import menu and the
  event "Full-size photos" card are hidden. See "Google Drive" below. **On in production since 30 Oct.**
- Photos get a 2048 px web copy from the studio's browser at upload (`PUT /v1/photos/:id/web`, `photos.web_copy`,
  `Photo.webUrl`); show photos with `displayUrl(photo)`, download originals from `photo.url`.
  **A photo is `ready` (guests see it) as soon as its web copy is stored** (4 Nov, `showOnceWebCopy` in
  services/add-photos.ts; Drive imports insert ready): processing (faces, EXIF, 3072 copy) finishes in the
  background, so a 3,000-photo upload isn't hidden for an hour. Without a web copy a photo waits for processing.
  A processor rejection never hides an already-shown photo (`markFailed` only touches `processing`).
- **Photo files open only with a signature** (24 Oct, `lib/media-sign.ts`): never hand out a bare `/v1/media/...`
  photo address. Studio routes use `studioPhotosOut`, guest routes `guestPhotosOut` (web copy only, the original
  only when the gallery offers full-size downloads; a guest signature dies when the photo is hidden). Previews are
  not watermarked (only downloads, drawn in the guest's browser); the Watermark page says so.
- `features.email` (`/v1/meta`): false without SMTP/Resend. Then the gallery offers no emailed ZIP, sign-in shows
  Google + password only, and team invites are saved with `emailSent: false`.
- `FEATURES.phoneApp` off: no "Get the app" page, no QR "opens in the app", "studio page" not "studio app".
- **A new studio's free trial holds 3,000 photos** (`TRIAL_PHOTOS`, owner, 27 Dec; it was 50,000). Studios made before keep
  50,000. Raising one studio's limit is `studios.photos_limit` in D1. A lapsed trial still isn't stopped (payments off).
- While payments are off: renewing a gallery is free, events hold 25,000 photos (0015), and a gallery stays open a
  year from creation even for a past date (0014, `galleryExpiry`). Big ZIPs come in parts (`services/zips.ts`).

## Google Drive (28 Oct; docs/GOOGLE_DRIVE_PLAN.md)

- **Google Cloud project (30 Oct): the client's project "IPC Ads Automation", number `946264784405`.** Google
  sign-in and Drive both use its OAuth web client (`946264784405-l48t…`); the dev account's old client was replaced.
  Redirect URIs on it: `<api>/v1/auth/google/callback` and `<api>/v1/drive/callback`; JS origin: the admin site.
  All five values are Cloudflare **secrets** (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_PICKER_API_KEY`,
  `GOOGLE_PROJECT_NUMBER`, `DRIVE_TOKEN_KEY`), not wrangler vars, so nothing is in this public repo. Never change
  `DRIVE_TOKEN_KEY`: it decrypts every studio's stored Drive token (changing it disconnects them all).

- **Scope `drive.file` only**, never `drive`/`drive.readonly` (restricted: yearly CASA audit). Connect is its own
  consent (`POST /v1/drive/connect`, owner), never at sign-in; Google's answer comes back to the studio site, which
  finishes it signed in (`POST /v1/drive/finish`), so a link from someone else can't connect their Drive. One `drive_connections` row per studio; the refresh
  token is AES-GCM sealed with `DRIVE_TOKEN_KEY` (`lib/seal.ts`); access tokens cached in KV `drive:at:<studio>`.
  Google refusing the token marks the row `revoked` (UI asks to reconnect). `services/drive.ts`.
- **Import**: Google Picker in the admin → `POST /v1/drive/expand` (folder contents; Google may refuse to list a
  picked folder → `closedFolders`) → `POST /events/:id/drive-imports` → `drive-import` jobs on the photo queue
  (10 files each, `services/drive-import.ts`) copy into R2 and make normal photos (`source: drive`,
  `photos.drive_file_id`, never twice per event). Web copy = Drive thumbnail at `=s2048` when it works.
- **Originals in Drive** (`events.originals_in = 'drive'`): uploads get `mode: 'drive'` sessions; the browser PUTs to
  a Google resumable session URI (`putDrive` in http.ts), completion checks the file is in the album's folder.
  `photos.storage = 'drive'`: `r2Key` still names the would-be path so the web copy and signatures work; the
  original is read through `openOriginal()` (`services/originals.ts`), falling back to the web copy
  (`X-Frameline-Fallback: web-copy`). Processing uses the web copy (`webOnly`). Deleting in Frameline leaves Drive alone.
- **Big Drive picks** (23 Dec, a client's complaint): of 28 client studios with Drive connected only 4 had imported, at
  most exactly 50 photos and never a folder. Confirmed live: with `drive.file` a picked
  folder lists nothing (or only files picked before), and Ctrl+A in Google's window takes only what it has loaded, 50 at a time: click a
  photo, press End until the last one, then Ctrl+A (120 of 120 selected).
  Now: a closed folder has an **Open** button (picker `setParent`), **Add more photos** adds to the same import,
  `unreadable` counts files Google refused, picks over 500 go in parts. Studio AutoPilot has its own copy of the
  picker (`apps/web/src/features/gallery/drive-picker.ts`, `DriveImport.tsx`): the same fixes since 24 Dec (its `b6617cbf`).
- New photo rows go through `addPhotos()` (`services/add-photos.ts`): uploads, imports and Drive uploads share it.
- **Uploads into Drive** took ~6 s a photo (three folder checks at Google before every two photos): an album folder just
  seen is trusted for 5 minutes in KV (`drive:folder:<id>`), Google calls run 6 at a time (`lib/in-parts.ts`), and the
  studio app sends 4–10 photos a round by weight (`nextRound`, UploadDock), four at a time. What is left is Google's
  own ~3 s per call.
- Test page: `/drive-test.html` on the admin site (folder listing, thumbnail size, browser upload to Drive).
- **Drive is a main action, never only in a ⋯ menu** (owner, 29 Oct). Where it shows (all hidden while the server
  switch is off): event header "From Drive" next to Upload; empty event / empty album; Upload dialog; Home "Import
  from Drive" (`/?upload=drive` picks the event); first-run card + Getting started "Connect Google Drive"; event
  card menu; ⌘K; More menu (`withDrive` in nav.ts); New event "Keep full-size photos in Google Drive"
  (`originalsIn` on POST /events); event Settings "Google Drive" card (folder link, import); viewer "Open in
  Drive" (`Photo.driveFileId`/`originalInDrive`, studio only); a progress line above the grid while imports run.
  (Since 1 Jan 2027 Upload and From Drive show by the kind of gallery, and New event asks for the kind.)
  Connecting from the import window comes back to it (`startDriveConnect` / `takeDriveReturn`, `lib/drive.tsx`).

## PINs

- The **event PIN** only opens the gallery; with face privacy on, guests then see only their own photos.
- The optional **full-access PIN** (`settings.fullAccessPin`, `POST/DELETE /events/:id/full-pin`) is for the couple
  and family: every photo. Never sent to guests; never equal to the event PIN. Sample Riya/Mehta galleries use 8642.

## The processor (apps/processor) and the VPS

- VPS: Hostinger + Coolify, 4 vCPU / 16 GB / 193 GB, shared with Studio AutoPilot and other apps (~40 containers,
  load ~0.5). SSH: `ssh -i ~/.ssh/id_ed25519_studioautopilot_vps root@72.61.239.209`.
- **Installed 4 Nov 2026**: `/root/frameline` (public https clone), `apps/processor/.env` (chmod 600: PROCESSOR_TOKEN,
  R2_* from an R2 token scoped to frameline-media, IP-locked to the VPS, PROCESSOR_HOST), models in
  `apps/processor/models`. Address `https://processor.72-61-239-209.sslip.io` (Traefik, Let's Encrypt). Worker
  secrets `PROCESSOR_URL` + `PROCESSOR_TOKEN` set (`/health` → `processor: http`); `AI_FEATURES` "on" since 27 Dec.
  Update: `cd /root/frameline && git pull && docker compose -p frameline-processor -f apps/processor/docker-compose.vps.yml up -d --build`
  (not automatic: CI doesn't deploy it). Image is 3.3 GB (worth slimming).
- **R2 refuses the processor over IPv6** (its key is locked to the VPS's IPv4): 59 photos got 403 since 14 Nov, all
  recovered on retry. `src/index.ts` forces IPv4, live since the 26 Dec rebuild
  (`fdd5f63`; the version before it is kept on the VPS as image `frameline-processor-processor:rollback-10c26cf`).
- Load limits: the photo queue has `max_concurrency: 2`; the processor's `Limiter` runs 2 photos at once with 20
  waiting (`PROCESSOR_MAX_JOBS`, `PROCESSOR_MAX_WAITING`), then answers 503 `{"error":"busy"}`; the API re-queues a
  busy photo as a fresh message (never spends its retries); other 503s count as an outage
  and are queued again (up to 100 times), and the cron picks up photos left waiting. HEIC is read with `heic-decode`
  and pictures over 120 MP are refused (`src/image.ts`). 2-minute timeout per photo.
- Measured 4 Nov: 2.5–2.9 CPU-s per 24 MP photo (i3-12100). On the VPS six 12 MP photos took 8.4 s together
  (~2,500/hour at 12 MP, ~1,300–1,800/hour expected at 24 MP), ~1.4–1.6 cores busy, ~550–630 MB RAM, idle ~100 MB.
  A crowd photo found 21 faces.
- **Selfie search (4 Nov, `10c26cf`)**: the guest's browser sends the selfie itself (upright JPEG ≤ 1280 px) to
  `POST /v1/public/events/:shortId/faces/selfie` (studio face links: `POST /v1/events/:id/faces/selfie`); the API
  passes it to the processor's `/embed` (same YuNet + SFace, in memory, jumps the photo line), takes the biggest
  face and matches in Vectorize (`searchBySelfie`, services/faces.ts). Never stored. Chosen over onnxruntime-web
  because SFace is 39 MB per guest phone. Live check: same face 0.93–0.96, next best ≤ 0.32 (match floor 0.5),
  0.3–0.5 s a selfie. Not yet tried with a real selfie against a real event's photos (different photo, light).

- **Who is who (27 Dec, `services/face-groups.ts`, migration 0020)**: a face is compared with a person's *average* face
  (`people.face_sum`), never with one earlier face (that chained strangers together), and two faces in one photo are
  never the same person. Limits (JOIN 0.5, MERGE 0.7, a selfie SURE 0.55 or MAYBE 0.42 with a clear LEAD) were measured
  on 26,430 real faces of 30 galleries: same person kept together 81.5% -> 90.3%, a selfie finds its own group 61% -> ~89%,
  a stranger gets somebody's photos 12.5% -> ~4%. Measure again before changing one. Vectorize only keeps the
  embeddings now (and matches events that still have people without an average, like the samples).
  All 31 real galleries were regrouped the same day (26,430 faces). Not tried yet: a real phone selfie. Retest set: event
  "Claude QA - Live test 9 Nov" (D4A8FA3), five QA27_* photos.

## Email and the support desk

- **Email**: `services/smtp.ts` (Gmail / Workspace over cloudflare:sockets, App Password) when `SMTP_USER` +
  `SMTP_PASS` are set; else Resend (`RESEND_API_KEY`); else production refuses to send. Gmail limits ~500/day
  (personal), 2,000 (Workspace).
- **Book a call is the way to a person** (owner, 19 Oct; it replaced the 17 Oct Google Sheet + inbox, which are
  gone along with screenshot uploads and the morning summary -- never bring them back). `SUPPORT_CALL_URL` (wrangler
  var, the owner's booking page) → `/v1/meta` `features.supportCallUrl` → Help's first card. The booking app handles
  everything after the booking. Studio AutoPilot does the same with its own `support_call_url` (its 0272, 0273).
- **Ask a question** (Help): `services/support-ai.ts` answers each ticket from the help guides
  (`packages/shared/src/help.ts`, only features that are on) and the studio's facts; Groq (`SUPPORT_AI_API_KEY`)
  then NVIDIA NIM (`SUPPORT_AI_FALLBACK_API_KEY`); bugs, billing, account and malformed answers are handed over:
  `ai_state` human and the answer ends with `handOverLine()` (Book a call, else WhatsApp); the assistant then stays
  quiet on that ticket and the thread shows a Book a call button.
  - Help page shows a WhatsApp link only when `SUPPORT_WHATSAPP` is set (a made-up number used to be hard-coded).
  - Keep the help guides true: the assistant repeats them word for word.

## Launch status (17 Oct review)

Works live (checked as a studio and as a guest on a phone): Google sign-in, create event, upload (23 photos in
51 s), processing, share link/PIN/QR, guest PIN + registration + browse + viewer + watermarked download,
full-access PIN, Studio AutoPilot link. Ready for a pilot with friendly studios on the trial; not for a paid launch.

Before real studios: delete the production sample studio "Northlight Studio" (its galleries 6402F9F, 7A1C0B2 are
public, PIN 5211 is in this public repo) — needs the owner's yes.
Before charging: Razorpay keys; KYC/payouts for selling (keep selling off). Soon: a real domain, real Terms and
Privacy (guests give phone numbers), the support AI key.

**23 Oct: launching with AI off and no payments** (batch 11 in docs/STUDIO_AUTOPILOT.md). What isn't real is
hidden or says so: selling, payouts, card/UPI, invoices without a seller, "Notify me", reminder emails, face finding.

**Pending (owner):**
- Real company name, GSTIN and address for invoices: wrangler vars `SELLER_NAME`, `SELLER_GSTIN`, `SELLER_ADDRESS`
  (production vars in `apps/api/wrangler.jsonc`). Until then no invoice downloads.
- Email: **done 4 Nov** (`SMTP_USER` = dev@gratefulworldventures.in, Workspace App Password; `features.email` true,
  sign-in code delivered). The App Password was pasted in chat: replace it with a fresh one. Set up DKIM/SPF/DMARC
  for gratefulworldventures.in if not done; move to a Frameline address once the domain exists.
- Razorpay keys. **Before adding them, extend trial studios' `valid_till`**: a lapsed trial is only enforced once
  payments are live, so every old trial would be locked out of uploads the moment the keys go in. Renewals stop
  being free at the same moment.
- Legal review of `apps/admin/public/terms.html` and `privacy.html` (both drafts; operator Grateful World Ventures
  (OPC) Private Limited, address and GSTIN still "to be added").
- A real domain.
- Make both GitHub repos private.
- Northlight sample studio stays for testing until launch, then delete it.
- Processor hosted and selfie search built (4 Nov). All 88 older photos re-processed (pushed straight onto the
  `frameline-photos` queue with the Cloudflare API, 35 faces, 0 failed). Before `AI_FEATURES` on: a real selfie
  test (the owner's own photos + a selfie), legal review of `privacy.html` (DPDP wording added 4 Nov: grievance
  officer, Board, nomination, children, storage outside India) and the gallery's selfie consent line.
- Security headers (4 Nov): `apps/*/public/_headers`. Studio site: `frame-ancestors 'self' studioautopilot.in`
  (ready for showing Frameline inside Studio AutoPilot); gallery may be framed anywhere.
- Google Drive (keys in, switched on 30 Oct): restrict the Picker API key (Picker API only, websites
  `https://frameline-admin.pages.dev/*`); confirm the consent screen is published "In production" (in Testing only
  test users can sign in with Google); run `/drive-test.html`; brand verification once the real domain exists;
  Google user data section in `privacy.html`.

Live test data: event "Frameline Test – Demo Wedding" (`ev_2iat4iwano8v`, gallery `B6F105B`, PIN 7883,
full-access 2378) in the owner's studio, with 23 screenshots and test guests. Delete when done.
The owner's signed-in account is for testing (29 Oct: "you can create test data in my signed in account"). Added
29 Oct: event "Claude QA - Sharma Wedding" (`ev_aqpsc2hzm4vx`, 6 photos, albums Photos + Haldi, host
qa-couple@example.com), guest "Claude Test Guest" (+91 90000 00001) on B6F105B with 2 approved guest photos,
Smart QR "QA studio front desk", team invite qa-shooter@example.com, support ticket "QA test: …".
30 Oct: Drive connected to the owner's Google account; a "Frameline test" folder in their Drive (8 generated
photos, Haldi/ + Reception/) imported into the QA event; demo event "Demo - Kapoor Wedding" (`ev_d6l6ov3et1eu`,
gallery 6C45B68, PIN 5751, 8 photos). Demo recordings (GIFs, not committed): `docs/demo/`.
30 Oct, Studio AutoPilot live test: the owner's Studio AutoPilot company is now linked to "Harsh Solanki's Studio";
galleries made from its test projects "QA Test Project" (Drive on, 8 photos imported from the Drive test folder)
and "QA Test Enquiry project" (Drive off, empty). Screenshots: `docs/demo/studio-autopilot-drive/`.
23 Dec: event "Claude QA - Drive 120" (`ev_j6cg4jdbvjj4`, PIN 5283, full-size photos in the owner's Drive, 120 + 62 generated
photos), and the 120 imported into the QA event's album "From Google Drive". 24 Dec: the same 182 imported through Studio AutoPilot into its "QA Test Enquiry project" (gallery B7692F4).
1 Jan 2027: event "Claude QA - Drive gallery 1 Jan" (`ev_7b67h4kfkxcn`, gallery 3410CA4, no PIN, 3 photos) from the folder "Frameline
test" made in the Drive of "Developer Grateful's Studio".
31 Dec: event "Claude QA - Drive light" (`ev_ghvuqiz68giq`, PIN 1576, 3 photos from the Drive test folder): live check that an
import keeps only the 2048 px copy.

## Session log

- 15–19 Oct 2026 (Claude, terminal on the owner's PC): screenshots for the studio demo (`E:\BuildOurs\_screenshots`),
  live testing, Support page 422 fix (`e3eb4d6`), full-access PIN (`2f0d9f2`), Studio AutoPilot reads + notices
  (`eef85ad`), AI switch (`9299785`, `2a50d19`), processor load limits (`7795314`), support desk + Gmail SMTP
  (`fdf51ed`), Book a call replaces the Sheet (19 Oct). Studio AutoPilot side: `6b7a02a` (galleries list, Settings → Gallery, photos bell, 0264).
- 24 Oct 2026: launch review (security, API, both apps). Fixed: guests could fetch every original unwatermarked,
  PIN lock could be raced, past-dated galleries opened expired, 10k event cap, ZIPs cut at 4 GB, email-less
  failures, unbounded guest uploads/SVG, studio "guest" quota bypass, app/selfie/WhatsApp copy. Still open (not
  asked yet): script-src CSP on both Pages sites, thumbnails smaller than 2048 px for grids, index on
  `photos.copied_from`, guest Terms link + consent line. (KYC links, the `expiry` guide and the Razorpay check were
  fixed 17 Nov.)
- 27–28 Oct 2026: Camtom audit (camtom.in keeps photos in the studio's own Drive; face matching on its own Google
  Cloud servers, not Google Photos), then Google Drive import + originals in Drive (migration 0016), off until the
  owner's Google setup. Note: `node_modules` links pointed at the old `E:\BuildOurs\Kamero-Clone` path; fixed with
  `pnpm install --frozen-lockfile --config.confirmModulesPurge=false` (CI=true).
- 17 Nov 2026 small fixes: KYC documents open only with a studio signature (`isPrivateAssetKey`, not cached
  publicly); `POST /public/orders/:id/confirm` refuses orders without their own Razorpay order (international
  orders could be marked paid with another payment's signature); new events default to today; Home's fake
  "Watch" video card removed; import window closes after handing off to a new tab inside Studio AutoPilot;
  expiry/limit help guides have payments-off versions (`needs: 'paymentsOff'`); Renew no longer says photos are
  deleted 7 days after expiry (nothing deletes expired events).
- 29 Oct 2026: Drive made a main action (`00619df`), then a live test in Chrome. Fixed: studio profile couldn't be
  saved at all without a logo (`logoUrl: ""` was refused; now "" removes it) and demanded phone + city; no way to
  edit an event's city, last day or type (`endDate: ""` clears it); no way to change your own name (Settings → Your
  account, `PATCH /v1/me`); photo sizes invented as 6000 × 4000 while no processor runs (now read from the file,
  `imageSize`); share message offered an app that doesn't exist; "Add photos" packs offered while payments are
  off; trial date shown after it passed; Drive button overflowed the event header on phones. Still open: no
  personal profile photo (users have none in the DB).
  Second pass the same day (live, with test data): approved guest photos never showed in the gallery while review
  was on (now the server counts only visible ones in Guest uploads); host and team invites said "Invite sent"
  with email off; "Buyers" event type and support "Phone app / Desktop uploader" offered things that don't exist;
  studio page preview ignored the logo and said nothing when every event has a PIN. Checked working: guest PIN,
  sign-up, browse, favourite, download, Download all, guest upload + review, albums, move, trash/restore, QR,
  reports. The support assistant hands everything to a person (no `SUPPORT_AI_API_KEY` yet).
- 22 Dec 2026, full audit (API, gallery, studio app, processor, dependencies), then fixes. Security: Drive connect and
  Google sign-in states bound to the browser that started them, PIN guessing and mail flooding limited, CSV formulas
  neutralised, uploaders see no billing, tickets or other pages. Data loss: expired guests came back as strangers,
  one bad file stopped a whole upload, same-named files from two cameras were skipped (now name + size), a failed
  download saved a coloured blank, photos stuck "processing" after an outage, phone HEIC failed. New: people in
  several studios switch between them in the account menu (`X-Studio-Id`, `chosenStudio`; Studio AutoPilot's link
  opens its own studio); "Every guest signs up first" is the true name of access `registered` (nobody approves).
  A gallery without a PIN no longer asks for one on Download all. Left for later: sign-in links from someone else can
  still sign a person in to that someone's studio (Google/SSO hand-over in the URL); one queue for photos and ZIPs;
  a sweep of orphan rendition files in R2; recount `photosUsed` when the team grants a plan; team invites reveal
  whether an account exists. Processor changes need the VPS rebuild command above.
