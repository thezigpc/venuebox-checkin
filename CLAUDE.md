# Check-in: project notes

A check-in terminal: a patron types their phone number on a kiosk and is welcomed. An **app
module for a Bar Games box** (`kind: "app"`, id `checkin`, port 3016; the "Venuebox" prefix
means it's built for a box). It also runs standalone for development.

**Two rules hold in every change:**
1. **Phone numbers and emails are personal data.** Phones are E.164, shown masked (`maskPhone`,
   the SDK's `maskEmail`) everywhere. Never log one, never put one in an event, never send one
   to the kiosk. The only responses that carry a full one are the staff's `reveal` (one member,
   logged) and the owner's export (behind a confirm). Tests check the staff lists, the events
   and the calls to core for leaks.
2. **Only kiosks check people in, and phones at the venue when staff allow it.** Everything
   under `/api/kiosk` except `me` and `claim` needs one of them; `station(req)` in
   `server/src/app.ts` is the one place that decides.
   - A kiosk (`isKiosk`): a screen plugged into the box (`bg.screen(req)`), or a screen with our
     signed cookie.
   - A phone (`phoneState`): only with "Phones can check in" on (off by default), only when the
     box says it's on the venue's own network or Wi-Fi (`bg.onSiteVia`: "local" or "venue-ip",
     never "whitelist"), and with "only during opening hours" on, only while the box's hours say
     open (widened by the staff's grace minutes). Each phone gets a few check-ins a day.
   - Being staff is never enough, and staff can't check someone in from the staff page or the
     counter. A box screen with one of our views (the counter) is never a kiosk.
3. **A member's PIN is the box's to check.** A member with one gets nothing from the kiosk (not
   their name, not "already checked in") until it's right. Never fall back to the local file
   once members have moved to the box (`VenueMemberStore`).

## Where things are
- Brief: `BRIEF.md`. Box integration report: `BARGAMES.md`.
- Platform: `C:\CodeProjects\GameBroker` (docs/SDK.md, integration/README.md). **Don't edit it**,
  nor GameKit (`C:\CodeProjects\GameKit`) or other modules. Platform needs go to the GameBroker
  session (ListAgents; its name starts with "GameBroker") as "SDK requests".
- Pattern source: `C:\CodeProjects\VenueboxPhotoWall` (read only).
- Members on the platform: `C:\CodeProjects\GameBroker\docs\MEMBERS.md`.
- Vendored: `vendor/bargames-sdk-0.27.0.tgz`, `vendor/bargames-gamekit-0.10.6.tgz`. New versions
  arrive under new file names; never overwrite a tarball (the lockfile pins its hash).

## Layout
npm workspaces, TypeScript, Express 4, React 18 + Vite 5, Node 22, tests with `node:test` via tsx.
- `shared/`: phone parsing/formatting/masking (`phone.ts`, libphonenumber-js), first names,
  what staff may change about a member (`memberEdit.ts`),
  settings and their limits, the 4 AM day start, API types.
- `server/`:
  - `app.ts`: routes, `station`/`isKiosk`/`phoneState`, the cookie, CSV export, retention sweep.
  - `members.ts`: `MemberStore` (the interface). **All member storage goes through it.**
    `CoreMemberStore` is the box's members (`bg.members`), `JsonMemberStore` the app's own file,
    and `VenueMemberStore` picks between them and moves the file's members to the box once.
  - `visits.ts`: the visit log (append-only file). `kiosks.ts`: invites, the signed cookie.
  - `checkin.ts`: the rules (repeat window, PINs, the per-check-in token for the name, a first
    PIN and the phone link). `hooks.ts`: `CheckInHooks`.
  - `bargames.ts`: the event name, venue name, time zone, country and opening hours.
  - `live.ts`: the counter screen's feed (member ids only; long polling).
  - `media.ts`: the kiosk's slides and logo. Every upload is re-encoded with sharp (never kept
    as sent, never SVG); served to any screen from `/api/media` (posters, nothing personal).
- `client/`: `/kiosk` KioskPage, `/admin` AdminPage and `/counter` CounterPage (both behind
  `StaffGate`; the counter is the staff's live screen), `/` KioskPage with
  `phone` (a patron's own phone; HomePage when it may not check in).

## Seams for later (search for `SEAM`)
- `CheckInHooks.onCheckIn(member, visit)` → rewards (`bg.members.award`), SMS. Not a POS: a
  connector (`C:\CodeProjects\VenueboxCloverConnect`) is its own module and hears check-ins
  from core.
- Consent (`consent.sms`, `consent.email`) is read and exported, never set here yet.
- Still to come on the platform: sign-in by text, rewards rules, a member's own page.

## Data (`DATA_DIR`, `/data` in the container)
`members.json` (only while the box doesn't keep the members; emptied when they move),
`members-moved.json` (the mark that they moved), `visits.log` (`<epoch ms>,<member id>,<visit
number>` per line), `kiosks.json` (the signing secret and the kiosks), `settings.json` (no
`country` key means "follow the venue's"), `admin.json`, `media.json` with `media/` (the
slides and logo, a new file name per upload).

## Testing on this PC
- `npm test`, `npm run typecheck`, `npm run build`.
- Mock box: `MSYS_NO_PATHCONV=1 npx bargames mock-box . --base /checkin --game http://127.0.0.1:3116 --port 7286 --core-port 7296`,
  then the server with the env it prints, `PORT=3116`, and `DATA_DIR` set to a **Windows** path
  (a Git Bash `/c/...` path becomes `C:\c\...` in Node). Start the server with
  `MSYS_NO_PATHCONV=1` too, or Git Bash turns `BG_BASE_PATH=/checkin` into a Windows path and
  the pages load with no scripts.
- On the mock box: `/__bargames/dev/screen?name=Door&touch=1` makes the browser a box screen (a
  kiosk with no setup), `...&view=counter` a counter screen (no sign-in, counter scope only), `/__bargames/dev/off-site` puts it away from the venue, and members are
  allowed without asking. Its pretend members: Sam (+1 828 555 0142) and Riley (email, PIN 1234).
- The tests' fake core (`server/test/helpers.ts`) runs the SDK's own `MemberBook`; pass
  `{ members: true }`, and flip `core.manage` to play the venue's switch. Staff sign-in on the mock:
  `http://localhost:7286/checkin/__bargames/staff?next=/checkin/admin`.
- `?bg_keyboard=1` on `/kiosk` shows the box's on-screen keyboard on the first-name step.
- The kiosk clears itself after 30 s idle. A headless Chrome tab in the background stalls
  screenshots for longer than that, so bring the tab to the front before driving it.
- Other sessions run servers too: check ports are free first, and stop only the PIDs on your
  own ports, never processes by name.
- Bump `version` and the `image` tag together. Ask the user before creating the GitHub repo,
  before pushing, and before anything touches the box.
