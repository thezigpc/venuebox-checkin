# Bar Games integration: Check-in (app)

**Level 2, `kind: "app"`, SDK 0.19.0, game kit 0.10.6 (0.1.0).** A patron types their phone
number on a kiosk and is welcomed; staff see who checked in. Built for the box: it uses the
box's screens, staff sign-in through the box and the box's admin password.

## Manifest
`bargames.json`: id `checkin`, `kind: "app"`, port 3016, `routing.basePath: true`.
- **Routes:** `table` `/kiosk` (the check-in screen), `admin` `/admin` (the staff page),
  `player` `/` (a short "check in on the kiosk" page, so a phone that lands there isn't lost).
- **Events:** `x-checkin-checked-in`. **Commands:** none.
- **Other:** `network.internet: false` (nothing leaves the box), `env.DATA_DIR=/data`, memory `256m`.

`npx bargames validate .` passes, with the expected "not pinned by digest" warning.

## `npx bargames check` (mock box `--base /checkin`, server on spare port 3116)
```
checkin@0.1.0 · level 2 · http://127.0.0.1:3116
✓ health /health → 200
✓ /__bargames/venue.json returns the box's branding ("Check-in (mock)")
✓ /__bargames/theme.css served
✓ phone page (routes.player) / → 200
✓ TV view (routes.table) /kiosk → 200

all checks passed
```
On Windows with Node 24, the CLI then prints the known libuv `Assertion failed … async.c`
line as it exits, after the result.

## Event
**`x-checkin-checked-in`** is sent on every new visit (`server/src/app.ts`, the `onVisit`
callback given to `CheckInService`). No room and no session kind. Its `data` is
`{ visit, firstVisit }`:
- `visit`: which visit this is for the member (1 on the first);
- `firstVisit`: true on the first.

It carries no phone number, no name and no member id. A repeat inside the window ("You're
already checked in") sends nothing. A test reads everything sent to the fake core and checks
it for digits of the number and for the name.

The brief asked for `checked_in`; custom events must start with `x-`. GameBroker plans
`checked_in` as a standard event in SDK 0.20.0, and the constant (`CHECKED_IN_EVENT` in
`server/src/bargames.ts`) changes then.

## Only kiosks can check people in
The pages are public, so a screen has to be made a kiosk by staff (`server/src/kiosks.ts`).
- **Add a kiosk** (staff page) makes a one-time invite, good for 15 minutes:
  - a link, `/kiosk?setup=<32 random bytes>`, shown with a QR code;
  - the same thing as an 8-digit code, to type on a screen that can't open a link.
- **Claiming** (`POST /api/kiosk/claim`) works once. The screen gets the cookie
  `checkin_kiosk=v1.<kiosk id>.<HMAC-SHA256>`: `HttpOnly`, `SameSite=Lax`, `Secure` behind HTTPS,
  `Max-Age` 400 days (renewed on every page load).
  - `Path` is the prefix the browser sees: the gateway's `x-forwarded-prefix` on a box (only
    trusted there, and only when it's a plain path), else the app's base path, else `/`.
  - The page takes the token out of the address bar and history as soon as it loads.
- **The signing secret** is 32 random bytes made on first run, kept only in `/data/kiosks.json`.
  It's never sent to a page (tested).
- **Every check-in** verifies the signature and that the kiosk still exists, so **Revoke**
  works at once. A forged, altered or revoked cookie is refused and cleared.
- **Without the cookie** `/kiosk` shows "This screen isn't set up as a check-in kiosk" with an
  "Enter setup code" button, and `/api/kiosk/checkin` answers 403. Being staff, or being on the
  venue's Wi-Fi, doesn't make a screen a kiosk (tested).
- **Limits:** 8 wrong links or codes per address, and 40 in all, per 10 minutes; 30 check-ins
  per kiosk per minute. Addresses come from `bg.clientIp`.
- `isKiosk(req)` in `server/src/app.ts` is the one place that decides, so the box's screen
  header (see SDK requests) slots in there.

**The box's own touch screen:** the box casts `/kiosk` with no query, so the link can't reach
it. Staff show Check-in on that screen from the TVs page, tap "Enter setup code" on it and
type the code. Per GameBroker, the screen's Chromium profile is lost whenever the broker
container is recreated (every box update), so the code has to be typed again after an update
until SDK 0.20.0's `bg.screen(req)`. An iPad or PC keeps its cookie.

## The kiosk screen (`/kiosk`): step 7 checklist
- [x] The URL alone shows the screen: the keypad on a kiosk, the "isn't set up" message
  anywhere else. No prompt, no gesture.
- [x] No audio.
- [x] Fills the screen with no scrolling. Everything is sized in one unit, 1% of the height of
  the largest 16:9 box that fits (a 5:8 box on upright screens). Measured in headless Chrome,
  with nothing outside the viewport and nothing clipped:

  | Screen | Keypad key |
  |---|---|
  | 1920×1080 | 238×211 px |
  | 1280×720 | 158×140 px |
  | 3840×2160 | 475×421 px |
  | 768×1024 (upright tablet) | 173×106 px |
  | 1024×768 (iPad) | 127×112 px |
  | 390×844 (phone) | 105×64 px |
- [x] Recovers on its own: it asks the server what it is every 30 s, shows "can't reach the
  server" and keeps trying, reloads on a new client build while nobody is using it, and
  reloads 10 s after a render crash.
- [x] No animation.
- [ ] **It needs touch, on purpose.** This is a kiosk, not a display: on a TV with no touch it
  shows the keypad and nobody can use it. It isn't meant for "idle TVs show".
- **Typing:** the keypad is the app's own (0-9, Clear, ⌫), so it works with no keyboard. A real
  keyboard works too (digits, Backspace, Enter, Escape). The first-name field is a real
  `<input>` (`maxLength` 24) in a `<form>`, so GameKit's `<OnScreenKeyboard />` (mounted once
  in `client/src/main.tsx`) types into it on the box's touch screens and an iPad uses its own.
- **Nothing is left for the next person:** the number is cleared when a check-in is sent, on
  every reset and after 30 s with no taps; the welcome clears after 5 s; the name field has
  autofill off; nothing is written to the browser's storage.
- **The kiosk only ever hears** the patron's own first name and visit count, for the number
  just typed.
- It calls `markSharedScreen()` (no announcement strip) and keeps the screen awake itself. It
  doesn't call `tableMode()`, which would hide the pointer on a counter PC.

## Check-in rules
- Numbers are read with the venue's country setting (libphonenumber-js) and stored in E.164.
- The same number inside the repeat window (default 4 hours, counted from the latest visit) is
  the same visit.
- A first visit creates the member and the visit at once, then offers the first-name step. The
  name can be added once, only by the kiosk that made the check-in, within 5 minutes.
- Check-ins run one at a time, so two kiosks typing the same new number make one member.
- "Today" on the staff page starts at 4 AM in `ctx.venue.timezone` (the server's zone standalone).

## Privacy
- Numbers are masked in every list (`(•••) •••-0142`). **Show number** reveals one member's
  number for 20 seconds, and the server logs that it was shown (the member id, not the number).
- No full number is ever logged or sent in an event. The server's log lines carry member and
  kiosk ids only.
- **Delete** removes the member and rewrites the visit log without their visits.
- **Export** (`POST /api/admin/export` with `{"confirm":"export"}`) returns a CSV of members.
  Names that look like a formula are neutralised.
- **Retention:** visits older than the setting (default 365 days, 30 to 1825) are deleted at
  start, hourly, and when the setting is shortened. Members and their visit counts stay until
  staff delete them.
- Destructive steps confirm on the page, not with a browser dialog, so they behave the same
  on every screen (a box touch screen in the old `LOCAL_TOUCH=devtools` mode answers dialogs
  "yes" by itself).

## Seams for later (no behaviour in 0.1.0)
- **`MemberStore`** (`server/src/members.ts`): all member storage. Methods: `findByPhone`, `get`,
  `create`, `update`, `recordVisit`, `search`, `remove`, `list`, `count`. Visits stay in the
  app (`server/src/visits.ts`).
- **`CheckInHooks.onCheckIn(member, visit)`** (`server/src/hooks.ts`): for rewards, a POS
  connector and SMS. Called after the visit is saved; a failing hook is logged and ignored
  (tested with a hook that throws).
- **`Member.consent.sms`** `{ status: "none" | "pending" | "yes", at }`, always `none`.
  **`Member.handle`** is reserved for the platform's handles.

## Path routing (`/checkin/`)
`serveSpa(…, basePath)`, Vite `base: "./"`, every fetch through `bgUrl()`, and `main.tsx`
strips `basePath()` before it picks the page. The kiosk link staff copy is built from the
page's own address, prefix included.

## Checked by hand on the mock box (`--base /checkin`, headless Chrome)
1. `/kiosk` on a fresh browser: "This screen isn't set up as a check-in kiosk", in the mock theme.
2. `/__bargames/staff?next=/checkin/admin`: signed in by the box. Added a kiosk: link, QR and code.
3. Typed the code on the kiosk screen: the keypad appeared. `document.cookie` was empty (HttpOnly).
4. The keypad at the six sizes above.
5. Typed 828 555 014: Check in stayed off. One more digit: `(828) 555-0142`, Check in on.
   ⌫ and Clear worked.
6. Checked in: "You're checked in! What's your first name?", typed Sam, "Welcome, Sam!", and
   the empty keypad was back 4.9 s later.
7. The same number again: "You're already checked in, Sam!".
8. `0000000000`: Check in stayed off. A number typed on a real keyboard with Enter, name skipped.
9. With `?bg_keyboard=1` at 1080p, 720p and 4K: typed "Jo" on the on-screen keys and tapped
   Done. The field and the button stay above the keyboard (343, 229 and 687 px tall).
10. Typed five digits and waited: cleared after 30 s.
11. Staff page: 5 check-ins today, no full number anywhere on the page. Searched `0142`, showed
    and hid the number, deleted the member.
12. Revoked the kiosk: the screen went back to "isn't set up". Added another and opened its
    link: keypad, `?setup=` gone from the address, the staff page said it was set up, and the
    link a second time answered 404.

The mock box printed `x-checkin-checked-in {"visit":1,"firstVisit":true}` for each new visit.
No console errors and no unexpected 4xx or 5xx. The server log held no phone number.

Two bugs found this way and fixed: the staff page closed a new kiosk's link straight away, and
with the on-screen keyboard open the Done button moved as the keyboard closed mid-tap (the
first-name step is now pinned to the top).

## Tests (`npm test`: 66 pass)
- **Shared:** parsing by country, formatting as typed, masking, first names, settings limits,
  the 4 AM day start.
- **Check-in:** first visit and name step, the repeat window (and the setting), invalid
  numbers, the country setting, name tokens (once, own kiosk, 5 minutes), two kiosks at once,
  the per-kiosk limit.
- **Staff page:** every route needs a session; today's list and count; search; reveal; export
  (confirm, headers, content); delete (member, visits, files on disk); settings.
- **Retention:** by the setting, on a shortened setting, at start.
- **Kiosks:** no cookie; the link (cookie attributes, once); the code; expiry; cancel; guess
  limit; eight forged cookies; rename and revoke; renewal; the secret never served; `Secure`
  and `Path` under HTTPS and a prefix.
- **Kept across a restart:** members, visits, kiosks, and a kiosk's cookie; a half-written
  visit line.
- **Hooks:** once per new visit, a throwing hook ignored.
- **Bar Games:** standalone (venue.json, names, gateway headers ignored, a spoofed prefix
  ignored); on a fake box (the venue's name, box password, staff sign-in, guests refused at
  setup, the cookie path from the gateway's prefix, the event's data, today in the venue's time
  zone); pages under `/checkin`.

## Container
- Writes only under `/data`: `admin.json`, `settings.json`, `members.json`, `visits.log`,
  `kiosks.json`.
- Multi-stage `Dockerfile`, `USER node`, `/data` chowned, `linux/amd64` via the workflow.
- **Clean-checkout build and run on a Linux Docker host** (2026-11-26; `git archive` of commit
  2e04e82, a throwaway run, removed afterwards):
  - `docker build .` succeeded. Image size 363 MB.
  - `docker run --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges
    --memory 256m -v vol:/data`: started, and `/health` answered.
  - It runs as uid 1000. Writing to `/app` fails (read-only file system).
  - A check-in without the cookie got 403. Setup, add a kiosk, claim by code, check in,
    "already", and today's list all worked, and the kiosk's cookie still worked after a
    container restart.
  - Memory 23 MiB of 256 MiB. Not killed, no restarts. No phone number in `docker logs`.

## Image
- `ghcr.io/thezigpc/venuebox-checkin:<version>`, published by
  `.github/workflows/publish-image.yml` (the snippet, unchanged).
- Repo: https://github.com/thezigpc/venuebox-checkin (public).
- **0.1.0 is published** (2026-11-26): commit f2a89c6, "Publish image" run 45919756500, green
  in 40 s. An anonymous pull of 0.1.0 returned 200, so the package is public and a box can
  pull it.
- Not installed on any box yet.

## SDK requests
1. **A member/identity API in core** (GameBroker: SDK 0.20.0, to be agreed with the user).
   - Check-in needs a privileged scope, `"members": { "manage": true }`, approved by the venue:
     find by phone, create, update, record a visit, search, remove, export. That's
     `MemberStore` as written here.
   - Other apps get read-only `bg.member(req)` → `{ memberId, handle, checkedInRecently }`.
   - Core needs each visit's time (or `lastCheckIn`) for `checkedInRecently`: `recordVisit`.
   - `bg.members.linkUrl(memberId)` → `{ url, expiresAt }`, shown as a QR on the kiosk after a
     check-in, to link a phone with no SMS.
2. **A gateway header marking requests from the box's own screens**, with the display:
   `bg.screen(req)` → `{ id, name, touch } | undefined` (GameBroker: box 0.31.0 / SDK 0.20.0, a
   box-only cookie the broker sets in its own Chromium). Then "this box screen is a kiosk" is
   one tick on the staff page, and it survives box updates. Photo Wall asked for the same
   header for its kiosk limit.
3. **`checked_in` as a standard event** with `{ visit, firstVisit }` (GameBroker: SDK 0.20.0).
4. **Cast an app to a screen with a path or query** (or a persistent profile for plugged-in
   screens). Either would let a one-time link reach a box screen today. Not needed once 2 lands.
5. **A touch-only flag for `routes.table`.** The box offers every app's table view for idle TVs
   and for any TV. A kiosk page is useless on a TV nobody can touch; a manifest hint such as
   `"table": { "touch": true }` would let the box offer it only for touch screens.
6. **Nice to have:** `ctx.venue.country` (ISO code). The app has its own country setting now;
   the venue's would be a better default than "US".
