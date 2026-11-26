# Check-in: project notes

A check-in terminal: a patron types their phone number on a kiosk and is welcomed. An **app
module for a Bar Games box** (`kind: "app"`, id `checkin`, port 3016; the "Venuebox" prefix
means it's built for a box). It also runs standalone for development.

**Two rules hold in every change:**
1. **Phone numbers are personal data.** Stored in E.164, shown masked (`maskPhone`) everywhere.
   Never log one, never put one in an event, never send one to the kiosk. The only responses
   that carry a full number are the staff's `reveal` (one member, logged) and the owner's
   export (behind a confirm). Tests check the staff lists and the event for leaks.
2. **Only kiosks check people in.** `/api/kiosk/checkin` and `/api/kiosk/name` need the kiosk
   cookie. `isKiosk(req)` in `server/src/app.ts` is the one place that decides; being staff or
   being on the venue's Wi-Fi is not enough.

## Where things are
- Brief: `BRIEF.md`. Box integration report: `BARGAMES.md`.
- Platform: `C:\CodeProjects\GameBroker` (docs/SDK.md, integration/README.md). **Don't edit it**,
  nor GameKit (`C:\CodeProjects\GameKit`) or other modules. Platform needs go to the GameBroker
  session (ListAgents; its name starts with "GameBroker") as "SDK requests".
- Pattern source: `C:\CodeProjects\VenueboxPhotoWall` (read only).
- Vendored: `vendor/bargames-sdk-0.19.0.tgz`, `vendor/bargames-gamekit-0.10.6.tgz`. New versions
  arrive under new file names; never overwrite a tarball (the lockfile pins its hash).

## Layout
npm workspaces, TypeScript, Express 4, React 18 + Vite 5, Node 22, tests with `node:test` via tsx.
- `shared/`: phone parsing/formatting/masking (`phone.ts`, libphonenumber-js), first names,
  settings and their limits, the 4 AM day start, API types.
- `server/`:
  - `app.ts`: routes, `isKiosk`, the cookie, CSV export, retention sweep.
  - `members.ts`: `MemberStore` (the interface) and `JsonMemberStore`. **All member storage
    goes through the interface**: it moves to core later.
  - `visits.ts`: the visit log (append-only file). `kiosks.ts`: invites, the signed cookie.
  - `checkin.ts`: the rules (repeat window, first-name token). `hooks.ts`: `CheckInHooks`.
  - `bargames.ts`: the event name, venue name and time zone.
- `client/`: `/kiosk` KioskPage, `/admin` AdminPage (behind `StaffGate`), `/` HomePage.

## Seams for later (search for `SEAM`)
- `MemberStore` → the platform's member records (`/internal/members`, SDK 0.20.0 plan).
- `CheckInHooks.onCheckIn(member, visit)` → rewards, a POS connector (Clover), SMS.
- `Member.consent.sms` (always `none` now) and `Member.handle` (unused).
- `isKiosk(req)` → `bg.screen(req)` for the box's own screens (SDK 0.20.0 plan).
- The event is `x-checkin-checked-in` until SDK 0.20.0 adds `checked_in` as a standard event.

## Data (`DATA_DIR`, `/data` in the container)
`members.json`, `visits.log` (`<epoch ms>,<member id>,<visit number>` per line), `kiosks.json`
(the signing secret and the kiosks), `settings.json`, `admin.json`.

## Testing on this PC
- `npm test`, `npm run typecheck`, `npm run build`.
- Mock box: `MSYS_NO_PATHCONV=1 npx bargames mock-box . --base /checkin --game http://127.0.0.1:3116 --port 7286 --core-port 7296`,
  then the server with the env it prints, `PORT=3116`, and `DATA_DIR` set to a **Windows** path
  (a Git Bash `/c/...` path becomes `C:\c\...` in Node). Staff sign-in on the mock:
  `http://localhost:7286/checkin/__bargames/staff?next=/checkin/admin`.
- `?bg_keyboard=1` on `/kiosk` shows the box's on-screen keyboard on the first-name step.
- The kiosk clears itself after 30 s idle. A headless Chrome tab in the background stalls
  screenshots for longer than that, so bring the tab to the front before driving it.
- Other sessions run servers too: check ports are free first, and stop only the PIDs on your
  own ports, never processes by name.
- Bump `version` and the `image` tag together. Ask the user before creating the GitHub repo,
  before pushing, and before anything touches the box.
