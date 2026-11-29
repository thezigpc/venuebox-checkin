# Bar Games integration: Check-in (app)

**Level 2, `kind: "app"`, SDK 0.27.0, game kit 0.10.6 (0.6.0).** A patron types their phone
number on a kiosk and is welcomed; staff see who checked in. Built for the box: it uses the
box's screens, the box's members, staff sign-in through the box and the box's admin password.

**0.6.0 (published 2026-11-29, on the venue box since 2026-11-29, box 0.38.1).** SDK 0.27.0 (box 0.38.0): **the counter on the box's screens**.
- Manifest `"views"`: "Counter (staff)" (`/counter`, touch only, for staff), so staff put it on
  a touch screen from the TVs page, a Venuebox app's screen (desktop, Android) included.
  `"adminLinks"`: "Counter screen" in the box admin, next to Check-in's Settings.
- A box screen staff gave the counter view (`bg.screen(req).view === "counter"`, signed by the
  box) gets a **counter-only scope with no password**: `/api/counter/*` = today, finding a member,
  the live feed, one member's record, changing it, points, clearing a PIN. Nothing else: no full
  number ("Show contact" isn't offered), no export, settings, kiosks, media or deleting a member
  (`/api/admin` answers 401). Signed-in staff use the same routes, and keep "Show contact".
- **A screen with any of our views isn't a kiosk**, even on `/kiosk`: the view is the screen's
  assignment, not its address, so the counter can't check anyone in.
- Changes made from the counter screen are logged with `by: screen:<id>`.

**0.5.0 (published 2026-11-29, on the venue box since 2026-11-29).** The 20 s wait suits the
box: its gateway's proxy timeout is 60 s and the Cloudflare tunnel's about 100 s (GameBroker). The **counter screen** (`/counter`): a staff tablet beside the kiosk.
- Each check-in shows up as it happens (long polling `/api/admin/live`: plain requests that
  wait up to 20 s, so nothing to set up on the gateway; 81 ms from the kiosk's tap to the
  counter on the mock box). "Already checked in" shows too. An optional chime.
- The member's record opens beside it: visits, points, member since, last visit, recent visits,
  the points log, tags and the staff note. Masked contact, with "Show contact" (20 s, logged),
  as on the staff page.
- Staff change it there: first name, nickname, staff note, tags, birthday (month and day), ID
  checked, points (quick ±1/5/10 or any amount with a reason; never below zero), block with a
  reason and unblock, clear a PIN. All through `bg.members.update` and `award` (the box's
  members; standalone only the first name changes, and the rest says so).
- A new check-in never throws away an edit in progress: it waits in a banner ("Show them").
  Changes made elsewhere (another staff screen, the name typed at the kiosk) show up live.
- The feed carries member ids only, never a number or a name; the kiosk still never learns a
  member's id. Behind the staff sign-in (on a box it renews by itself while the tablet is signed
  in to the box admin). Staff still can't check anyone in from it.
- The staff page links to it ("Counter screen").

**0.4.0 (published 2026-11-29, on the venue box since 2026-11-29).** The kiosk's look, set by staff in a new "Kiosk look" card:
- **Layout:** the keypad alone (the default), or slides beside it, on the left or the right. The
  slides take 58% of the width and turn every few seconds (3 to 120, default 8) with a fade; the
  keypad side is a 42% panel laid out like an upright screen. The slides keep turning through a
  whole check-in. Upright screens and patrons' phones always get the keypad alone.
- **Slides:** staff upload up to 20 pictures (JPG, PNG or WebP, 15 MB each), put them in order
  and delete them. A picture of any shape is shown whole over a blurred copy of itself.
- **Logo:** one uploaded here, else the venue's from the box admin. Bigger than before, and with
  slides on and none uploaded, that side shows the logo and the venue's name large. Switches
  for the logo and for the venue's name.
- Every upload is re-encoded with sharp (slides to JPEG of at most 1920 px, the logo to PNG of
  at most 800 px with its transparency kept), so no metadata or anything hidden in a file is
  kept, and an SVG is never accepted. Images are served to any screen from `/api/media` (posters,
  nothing personal) under a new id per upload, cached for good. Staff-only routes upload.
- sharp adds its own prebuilt libvips to the image. A 48-megapixel upload raised the server's
  memory by about 64 MB (one upload at a time), well inside the 256 MB limit.

**0.3.1 (published 2026-11-29, on the venue box since 2026-11-29).** A grace period for "Phones only during opening hours": staff set
how many minutes before opening phones may start, and after closing they may keep going (each 0
to 240, default 0; passed to `venueOpen` as its margin). Tested at the edges (60 minutes before a
9 PM opening allows 8 PM, 59 doesn't; the same after closing).

**0.3.0 (published 2026-11-29).** SDK 0.24.0 (box 0.35.0): **phones can check in**.
- Two staff settings, both off by default: "Phones can check in" and "Phones only during
  opening hours". See "Who can check people in" below.
- At the venue means `bg.onSiteVia(req)` is "local" or "venue-ip"; a whitelisted address doesn't
  count. Opening hours are the box's business hours (`bg.venueOpen`, special dates included);
  kiosks ignore them, and hours the box doesn't know close nothing.
- The app doesn't declare `"openHoursOnly"`: the kiosk and the staff page work at all hours.
- `/` is now the check-in page for an allowed phone (HomePage otherwise). On a phone the link
  opens itself and comes back (`linkUrl(id, { next: "/?linked=1" })`).

**0.2.1 (published 2026-11-29, not installed on a box yet).** SDK 0.23.0 (box 0.34.0):
- `bg.members.access().box` tells a box that isn't answering from a venue that said no. When
  the box is silent, the staff page says so and no longer points staff at a setting; the box is
  asked again after 3 seconds, not 20. Once members have moved, a silent box still means no
  check-in (503), never the file.
- Today's list asks for its members with `bg.members.getMany` (one call, 500 at a time). A box
  before 0.34.0 answers 404 and is asked the way 0.2.0 did.
- `recordVisit`'s `at` is **not used**. Replaying needs a check-in taken while the box was
  away, and there can't be one: without the box the kiosk can't look a number up or check a
  PIN, and keeping numbers on disk to do it later would break two of this app's rules.

**0.2.0 (published 2026-11-29, not installed on a box yet).** What changed from
0.1.0, all from SDK 0.20.0 to 0.22.1:
- members live in the box's core when the venue allows it (`"members": { "manage": true }`),
  and the members 0.1.0 kept move there once;
- a member's PIN, a phone link (QR) after a check-in, blocked members;
- a screen plugged into the box is a kiosk with no setup code (`bg.screen(req)`);
- `"kiosk": true`, `"onSite": true`, the standard `checked_in` event, the venue's country.

## Manifest
`bargames.json`: id `checkin`, `kind: "app"`, port 3016, `routing.basePath: true`.
- **Routes:** `table` `/kiosk` (the check-in screen), `admin` `/admin` (the staff page),
  `player` `/` (a short "check in on the kiosk" page, so a phone that lands there isn't lost).
- **Events:** `checked_in`. **Commands:** none.
- **`"kiosk": true`:** the box offers `/kiosk` only for touch screens, never as what idle TVs show.
- **`"onSite": true`:** the gateway refuses the app for anyone away from the venue, even in
  open mode (staff still get in). Checked on the mock box: `/__bargames/dev/off-site`, then
  `/checkin/kiosk` answers 403.
- **`"members": { "manage": true }`:** the box's members, once the venue allows it under
  Settings → Members.
- **Other:** `network.internet: false` (nothing leaves the box), `env.DATA_DIR=/data`, memory `256m`.

`npx bargames validate .` passes, with the expected "not pinned by digest" warning.

## `npx bargames check` (mock box `--base /checkin`, server on spare port 3116)
```
checkin@0.3.0 · level 2 · http://127.0.0.1:3116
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
**`checked_in`** (a standard event since SDK 0.20.0; 0.1.0 sent `x-checkin-checked-in`) is sent on every new visit (`server/src/app.ts`, the `onVisit`
callback given to `CheckInService`). No room and no session kind. Its `data` is
`{ visit, firstVisit }`:
- `visit`: which visit this is for the member (1 on the first);
- `firstVisit`: true on the first.

It carries no phone number, no name and no member id. A repeat inside the window ("You're
already checked in") sends nothing. A test reads everything sent to the fake core and checks
it for digits of the number and for the name.

The constant is `CHECKED_IN_EVENT` in `server/src/bargames.ts`. POS connectors don't use this
event: they hear `visit` on their own stream from core, which `bg.members.recordVisit` causes.

## Who can check people in
`station(req)` in `server/src/app.ts` is the one place that decides: a kiosk (`isKiosk`), or,
when staff allow it, a patron's phone at the venue (`phoneState`). There are two ways to be a
kiosk.

**1. A screen plugged into the box** (`bg.screen(req)`, box 0.31.0). The box's own browser
carries a cookie only the gateway can read; the gateway sends `x-bargames-screen`. Nothing to
set up, no cookie of ours, and it survives box updates. Any box screen showing `/kiosk` counts
(the box only offers it for touch screens). The same headers without the gateway's
`x-bargames-via`, or standalone, make nobody a kiosk (tested).

**2. Any other screen** (an iPad, a PC, a screen on a box older than 0.31.0): staff add it by
hand (`server/src/kiosks.ts`).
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

`"onSite": true` is a second fence in front of both: away from the venue the gateway answers
403 before the app hears anything.

**Phones** (0.3.0; settings "Phones can check in" and "Phones only during opening hours", both
off by default). `/` is the same check-in page as `/kiosk`, with `phone` set. A phone that
isn't a kiosk may check in when all of these hold:
- staff turned "Phones can check in" on;
- `bg.onSiteVia(req)` (SDK 0.24.0) is "local" (the venue's network) or "venue-ip" (its Wi-Fi
  through the tunnel). "whitelist" doesn't count: staff whitelist addresses such as a home or a
  sister venue, and that person isn't at the bar. On a box before 0.35.0 it's `bg.onSite(req)`.
  Off a box, never;
- with "only during opening hours" on, `bg.venueOpen(ctx)` says open, widened by the staff's
  minutes before opening and after closing (0.3.1). Hours the box doesn't
  know (not set, older box) don't close anything, and the staff page says so.

A phone is told apart from another by a salted hash of its address on the venue's network (the
address isn't kept or logged). Each phone gets 12 tries per 10 minutes and 5 check-ins per 12
hours, because a number typed on a phone tells the phone that member's first name; the kiosk's
own limits are unchanged. On a phone the welcome stays until Done, and "Remember this phone"
opens `bg.members.linkUrl(id, { next: "/?linked=1" })` itself instead of showing a QR. A PIN
is asked for exactly as on a kiosk.

## Members
All member storage is behind `MemberStore` (`server/src/members.ts`). `VenueMemberStore` picks:
- **The box's members** (`CoreMemberStore`, `bg.members`) when `bg.members.access()` says
  `manage`. Every app on the box then sees the same people (`bg.member(req)`: a display name,
  never a number).
- **This app's own file** (`JsonMemberStore`, `/data/members.json`) standalone, on a box before
  0.33.0, and until the venue says yes. No PINs, points or phone links there.
- **The move:** the first time the box says yes, the local members go over with
  `bg.members.import` (ids kept where the box can; a number the box already has is merged). The
  app checks every one arrived, rewrites its visit log for any id that changed, empties
  `members.json` and writes `members-moved.json`. Asked again every 20 s, so approving in the box
  admin takes effect without a restart.
- **No way back by itself:** if the venue later turns access off, check-ins answer 503
  ("Check-in isn't working right now") and the staff page says where to turn it on. Falling
  back to the file would let someone in without the PIN the box holds.
- **PINs** (4 to 8 digits; the box checks them and locks after 5 wrong tries for 15 minutes):
  - A member with a PIN is asked for it after the number. Until it's right the kiosk says
    nothing about them, not even "already checked in".
  - The welcome offers **Set a PIN** to a member with none (typed twice). Changing one isn't
    offered; staff **Clear PIN** on the staff page (`clearPin` with `override`), or in the box admin.
- **Link my phone:** the welcome offers a QR of `bg.members.linkUrl(id)` (once, 10 minutes). It's
  shown only when the patron asks, so it isn't on screen for the next person.
- **One token per check-in** (`server/src/checkin.ts`): the first name, the PIN and the link are
  allowed only with it, only on the kiosk that made the check-in, for 5 minutes, and it's
  dropped when the welcome closes.
- **Blocked** (in the box admin): the kiosk says "Please see a member of staff", with no reason
  and no visit.
- **Email-only members** (made elsewhere) show masked in the staff lists (`r•••@example.com`).
  The kiosk checks in by phone number only.
- **Not used here yet:** points (`award`), nickname and handle editing, tags, birthday, SMS and
  email consent. Staff do those in the box admin.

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
- [x] No animation, except the slides' fade when staff turn slides on (none with "reduce
  motion").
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
- Numbers are read with the country setting (libphonenumber-js) and stored in E.164. The
  setting follows `ctx.venue.country` until staff choose another one on the staff page.
- The same number inside the repeat window (default 4 hours, counted from the latest visit) is
  the same visit.
- A first visit creates the member and the visit at once, then offers the first-name step. The
  name can be added once, only by the kiosk that made the check-in, within 5 minutes.
- Check-ins run one at a time, so two kiosks typing the same new number make one member.
- "Today" on the staff page starts at 4 AM in `ctx.venue.timezone` (the server's zone standalone).

## Privacy
- Numbers (and emails) are masked in every list (`(•••) •••-0142`). **Show contact** reveals one
  member's for 20 seconds, and the server logs that it was shown (the member id, not the contact).
- No full number or email is ever logged or sent in an event. The server's log lines carry
  member and kiosk ids only, and calls to core carry the number in the body, never the path.
- **Delete** removes the member (from the box, when the box keeps them) and rewrites the visit
  log without their visits. A member deleted in the box admin is counted in today's total but
  not listed.
- **Export** (`POST /api/admin/export` with `{"confirm":"export"}`) returns a CSV of members.
  Names that look like a formula are neutralised.
- **Retention:** visits older than the setting (default 365 days, 30 to 1825) are deleted at
  start, hourly, and when the setting is shortened. Members and their visit counts stay until
  staff delete them.
- Destructive steps confirm on the page, not with a browser dialog, so they behave the same
  on every screen (a box touch screen in the old `LOCAL_TOUCH=devtools` mode answers dialogs
  "yes" by itself).

## Seams for later
- **`CheckInHooks.onCheckIn(member, visit)`** (`server/src/hooks.ts`): for rewards (points per
  visit with `bg.members.award`) and SMS. Called after the visit is saved; a failing hook is
  logged and ignored (tested with a hook that throws). A POS is not a hook: a connector such
  as Clover is its own module and hears check-ins from core.
- **Consent** (`consent.sms`, `consent.email`) is read and exported, never set here.
- **Visits** stay in the app (`server/src/visits.ts`); core has the count and the last visit.

## Path routing (`/checkin/`)
`serveSpa(…, basePath)`, Vite `base: "./"`, every fetch through `bgUrl()`, and `main.tsx`
strips `basePath()` before it picks the page. The kiosk link staff copy is built from the
page's own address, prefix included.

## Checked by hand on the mock box (`--base /checkin`, headless Chrome)
- **0.6.0, the counter view** (`/__bargames/dev/screen?touch=1&view=counter`): `/counter` opened
  with no sign-in, no staff page link and no "Show contact"; `/api/admin/state` and `kiosks` from
  it answered 401; `/api/kiosk/me` said it isn't a kiosk. A kiosk check-in in another browser
  reached it in 82 ms, and +1 point saved. Signed in as staff, the counter keeps its staff page
  link. `bargames check`: all passed.
- **0.5.0, the counter screen:** the counter at 1280×800 and the kiosk in a separate browser (a
  box screen). A check-in on the kiosk reached the counter in 81 ms and opened the member; no
  full number on the page. Staff set a nickname, a note, a tag and a birthday and saved, added 5
  points, marked ID checked: all kept by the box, and the "just checked in" card took the new
  nickname. A new patron checking in while a note was half typed showed "A new member just
  checked in · Show them" and kept the typing. At 800×1280 nothing overflowed. No console
  errors. (One bug found this way and fixed: an effect returned a value React took for its
  cleanup, and the page crashed on the first keystroke.)
- **0.4.0, the kiosk's look:** uploaded a logo and three posters (4:5, 16:9, square) as staff,
  set "Slides on the left" and 4 seconds. On a box screen at 1920×1080 the slides turned (the
  second one after 4 s), the keypad panel fit with the keypad ending 16 px above the bottom, a
  check-in worked, and the slides kept turning under the welcome. "Slides on the right" at
  1366×768 and 1280×800 (touch laptops) fit. At 800×1280 (upright) the keypad was alone. With
  the slides deleted, that side showed the logo and the name large. The staff card at 1280 and
  390 wide: no overflow.
- **0.3.0, phones** (`/__bargames/dev/off-site?via=…`, `/__bargames/dev/hours?state=…`): with
  both switches on, a phone on "venue-ip" or "local" gets the keypad and checks in; "whitelist"
  and away are refused (staff away too); hours "none" allows it and the staff page says the hours
  aren't set; "closed" shows "Check-in on your phone is open during our opening hours" and the
  check-in answers 403 `closed`; "open" allows it again. At 390×844: keypad, welcome (stays
  until Done), "Remember this phone" opens the link and comes back to the keypad; no overflow.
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

## Tests (`npm test`: 113 pass)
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
- **Counter screen:** only staff hear the feed or change a member (a kiosk isn't staff); a
  check-in reaches a waiting screen at once (with "updated" for the kiosk's name step, which
  doesn't tell the kiosk the id) and "already"; a quiet wait ends empty; an old run or a bad
  number starts over; no number in the feed or the record; every field changed and cleared and
  kept by the box; edits checked (ten bad ones); block with a reason stops check-ins, a reason
  alone doesn't block anyone; points with a note, never below zero, newest first; PIN cleared
  and deleted are heard; standalone only the first name changes (409 for the rest).
- **Counter view (SDK 0.27.0):** who gets the counter (staff, the counter screen; not a kiosk
  screen, another view, spoofed headers, a bad session, or off a box); the screen reads and
  changes members, points, the feed and a PIN with no password; it can't reveal, export, read
  the staff state or settings, add kiosks, read media or delete (12 routes); it isn't a kiosk
  even on `/kiosk`; staff use the same routes.
- **Kiosk look:** the defaults; the layout and other choices checked; uploads and changes need
  staff (a kiosk isn't); a slide re-encoded to JPEG with no EXIF and at most 1920 px, served to any
  screen with `nosniff` and an immutable cache; an SVG, text, an empty body and a tiny image refused
  with nothing kept; unknown ids and path tricks 404; order (bad orders refused) and delete; at
  most 20 slides; the logo kept as a PNG with transparency, replaced and removed; all kept across
  a restart.
- **Members on a fake box** (the SDK's own `MemberBook` behind the box's paths):
  - a box screen is a kiosk with no cookie; spoofed headers and standalone are not;
  - the country follows the venue until staff choose one;
  - a check-in makes the member in the box and nothing in `members.json`; the name, the link
    and a first PIN with the check-in's token, and not from another kiosk;
  - a PIN is needed even for "already checked in"; wrong, right, locked after five; staff clear it;
  - a blocked member; an email-only member masked, revealed and exported;
  - today's list from the box; a member deleted in the box admin; delete from here;
  - the move from `members.json` (ids kept, a number the box already had merged and the visit
    log rewritten, a kiosk cookie from before still good);
  - access turned off after the move (503, the staff page's message) and on again;
  - a venue that hasn't said yes yet, then does.
- **Bar Games:** standalone (venue.json, names, gateway headers ignored, a spoofed prefix
  ignored); on a fake box (the venue's name, box password, staff sign-in, guests refused at
  setup, the cookie path from the gateway's prefix, the event's data, today in the venue's time
  zone); pages under `/checkin`.

## Container
- Writes only under `/data`: `admin.json`, `settings.json`, `members.json`, `members-moved.json`,
  `visits.log`, `kiosks.json`, `media.json` and `media/` (the slides and the logo).
- The container test below was run on 0.1.0. The Dockerfile hasn't changed since; the 0.2.0
  image was built by the workflow but hasn't been run as a container yet.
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
- **0.2.0 is published** (2026-11-29): commit 9ffcb5d, "Publish image" run 46229141178, green
  in 40 s. An anonymous pull of the 0.2.0 manifest returned 200, digest
  `sha256:e967beea4ef5fa8cbb5878028005702193410b317530faa6615bc5f73a3cb5d3`.
- **0.6.0 is published** (2026-11-29): commit d027f3f, "Publish image" run 46311488126, green
  in 44 s. An anonymous pull of the 0.6.0 manifest returned 200, digest
  `sha256:55dae9dc0f83bd5e0d0fcb556cdcaf0ceb57c7584f311c8aaf82c90497ca3f08`. Needs box 0.38.0 for
  the counter view and the admin link (an older box ignores both; the counter still works
  signed in as staff).
- **0.5.0 is published** (2026-11-29): commit cd60166, "Publish image" run 46309597149, green
  in 51 s. An anonymous pull of the 0.5.0 manifest returned 200, digest
  `sha256:63f546a1324d1c4c1380b6fc1c9a2226038647ca949da9773ff2c7d65ddbcb3e`.
- **0.4.0 is published** (2026-11-29, on the box the same day; GameBroker checked that sharp
  loads and encodes inside the container): commit 91fddb0, "Publish image" run 46308319872, green
  in 46 s. An anonymous pull of the 0.4.0 manifest returned 200, digest
  `sha256:65914aa56d72da48749a9593a7db1ad182b1d9d401369a1b8a630ff802dcdfc5`. The first image
  with sharp in it: not yet run as a container (the workflow built it on linux/amd64, and the
  lockfile carries sharp's linux-x64 build).
- **0.3.1 is published** (2026-11-29): commit ffac2f8, "Publish image" run 46294843892, green
  in 45 s. An anonymous pull of the 0.3.1 manifest returned 200, digest
  `sha256:1581f7f4995e68eb2616dbc363e06deeab195dac6700a3c05bc98b9da351ce8d`.
- **0.3.0 is published** (2026-11-29): commit 3c9c04f, "Publish image" run 46294016527, green
  in 42 s. An anonymous pull of the 0.3.0 manifest returned 200, digest
  `sha256:d629431fc451d634493cfb6f973ae0a93048efaec99510f57a477c9e723ef18a`.
- **0.2.1 is published** (2026-11-29): commit 2a81612, "Publish image" run 46230833559. An
  anonymous pull of the 0.2.1 manifest returned 200, digest
  `sha256:541135b3076a9e164a8619e2d1c07832aa6ebedc1034df25aeb5c4ee2942cf1a`.
- 0.3.1 is on the venue box (box 0.35.0) since 2026-11-29, installed by GameBroker (0.3.0
  before it, the same day). Phone check-in needs box 0.35.0 (older boxes: phones get the
  box's "on site" word, and the hours switch does nothing). 0.2.0 needs box 0.33.0 for members (it runs on older boxes with
  its own file), and the venue's OK under Settings → Members.

## SDK requests
All six from 0.1.0 were answered in SDK 0.20.0 to 0.22.0: members in core with a `manage`
scope, `bg.member(req)` and `linkUrl`; `bg.screen(req)`; `checked_in`; `"kiosk": true` for
touch-only table views; `ctx.venue.country`. Casting with a path isn't needed any more.

The three from building 0.2.0 were answered in SDK 0.23.0: `access().box`,
`bg.members.getMany(ids)`, and `at` on `recordVisit` (see 0.2.1 at the top for why the last
one isn't used).

**Done on the box (box 0.36.0, 2026-11-29; no SDK change):** a screen on a paired Venuebox
app, with Touch switched on in the box's TVs page, gets the signed `bg_screen` cookie in the
app's web view. So `bg.screen(req)` works there as it does for a screen plugged into the box,
and `isKiosk` takes it with no setup. Check-in needed no change (88 tests pass, box-screen
kiosk included). The desktop app's side (setting the cookie, kiosk and lock mode, reporting
touch) is being built in its own session; Android comes later.

**Done in SDK 0.27.0 (box 0.38.0):** the counter on the box's screens and in the box admin
(`"views"`, `bg.screen(req).view`, `"adminLinks"`); see 0.6.0 at the top.
