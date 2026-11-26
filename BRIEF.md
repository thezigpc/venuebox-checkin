# Venuebox Check-in: brief

**You are building a box-only app module** for the Bar Games box (the "Venuebox" prefix
means it only works on a box). The platform lives in `C:\CodeProjects\GameBroker` (public
repo thezigpc/venueplay).

**What it is:** a check-in terminal. A patron walks up to a touch screen at the door or the
counter, types their phone number on a big keypad and taps **Check in**. The screen says
hello ("Welcome back, Sam! Visit 5") and resets for the next person.

This is the first slice of a bigger plan: rewards, a Clover tab that opens on check-in, SMS
sign-up and member profiles come later. **0.1.0 is the scaffolding:** check-in by phone
number, the staff view, and clean seams for what comes next. Don't build SMS, Clover or
rewards yet.

## Read first

- `C:\CodeProjects\GameBroker\docs\SDK.md` and `C:\CodeProjects\GameBroker\integration\README.md`
  (vendor SDK 0.16.0 from `integration/`, or newer).
- **GameKit 0.10.6:** `C:\CodeProjects\GameKit` (`CHANGELOG.md`, README "On-screen
  keyboard"): `OnScreenKeyboard` with the number pad, `useSharedScreen`.
- **Patterns to copy** (don't edit them):
  - `C:\CodeProjects\VenueboxPhotoWall`: an app module, its kiosk/shared-screen page, admin
    page, `/data` storage, Docker and publishing.
  - `C:\CodeProjects\StageSignup`: a sign-up flow on a shared screen, staff controls.
- **Don't edit** GameBroker, GameKit or other modules. Send platform needs to the GameBroker
  session as "SDK requests".

## What to build (0.1.0)

- **Manifest:** `id: "checkin"`, `name: "Check-in"`, kind app, `port: 3016`,
  `routing.basePath: true`. Routes:
  - `table: "/kiosk"`: the check-in screen. The box can cast it to a touch screen plugged
    into the box ("Show on this TV"), and it also runs on an iPad at the counter.
  - `admin: "/admin"`: the staff page.
- **Kiosk screen:**
  - A big phone keypad (0-9, delete, clear) and the number shown as it's typed, formatted
    for the venue's country (US by default: `(828) 555-0142`). Use GameKit's number pad or
    your own; it must work by touch with no keyboard, and at 1920x1080 CSS (check 720p,
    4K and a portrait tablet).
  - **Check in** turns on once the number is valid. A first visit asks for a first name
    (optional, skippable). Then the welcome screen for about 5 seconds, and back to the
    keypad. Clear the number on every reset, and after 30 s with no taps.
  - The venue's theme and name. No other patron's data ever shows on the kiosk.
- **Check-in rules:**
  - Store numbers in E.164 (`+18285550142`).
  - The same number twice within a window (venue setting, default 4 hours) counts as one
    visit ("You're already checked in").
  - Keep per member: phone, first name (optional), first seen, last seen, visit count. Keep
    per visit: member, time.
- **Only kiosks can check people in.** The app's pages are on the public internet, so
  someone at home must not be able to check in a number.
  - The staff page has "Add a kiosk": it makes a kiosk link with a one-time token.
  - Opening the link sets a long-lived signed kiosk cookie on that device.
  - Without the cookie, `/kiosk` shows "This screen isn't set up as a check-in kiosk".
  - Staff can name and revoke kiosks.
  - The box's own touch screen gets the same kind of link: cast the kiosk link to it.
- **Staff page** (admin route):
  - today's check-ins, newest first, with the count;
  - members: search by the last 4 digits or a name;
  - kiosks: add, name, revoke;
  - settings: the repeat window, the country, and how long to keep visits.
- **Privacy:** phone numbers are personal data.
  - Show them masked everywhere (`(•••) •••-0142`). Staff can reveal a member's full number
    on purpose.
  - Never log a full number. Never send one in an event.
  - **Delete a member:** removes them and their visits.
  - **Export:** a CSV of members for the owner, behind a confirm.
  - **Retention:** visits older than the setting (default 365 days) are deleted
    automatically.
  - Store everything in `/data` (it goes into the box's settings backup). No secrets in the
    repo.
- **Events:** `checked_in` with `{ visit: number, firstVisit: boolean }` and no phone or
  name, so Tonight and Home Assistant can count arrivals.
- **Seams for later** (interfaces and comments only, no behaviour):
  - **MemberStore:** members live in the app's `/data` for now. They will move to the
    platform's member records in core (planned `/internal/members`), so keep all storage
    behind this one interface.
  - **CheckInHooks:** `onCheckIn(member, visit)` for rewards (points, "10th visit free"),
    a POS connector (Clover: open a tab) and SMS (welcome text, after consent).
  - **Consent:** a `consent` field per member (sms: none | pending | yes, with a date),
    always `none` in 0.1.0.
- **Tests:** phone parsing and formatting, the repeat window, kiosk cookie checks,
  retention, delete and export.

## The member SDK gets worked out here (added 2026-11-26)

Check-in comes first so the platform's member API can be designed against a real app.
VenueboxFantasy (`C:\CodeProjects\VenueboxFantasy\BRIEF.md`) is waiting on it, and so are
other patron-only apps.

The GameBroker session's current proposal is a draft for discussion, not a spec:
- **Members live in core.** Apps see only `{ memberId, handle, checkedInRecently }` through
  `bg.member(req)`, never phone numbers or names.
- **Sign-in is like guest hosts:** a cookie for the whole venue, set by the gateway, plus
  member headers.
- **A phone gets linked by scanning a QR on the kiosk after checking in.** That's free (no
  SMS) and proves the patron is in the bar.
- **Handles** are unique per venue and go through moderation.

**While you build 0.1.0:**
- Keep `MemberStore` small enough to move into core.
- Note every place where you want something from the platform: identity, the box's own
  screens, linking a phone, handles.
- Send those to the GameBroker session as SDK requests early, not only at the end. The API
  gets settled with you and the user before anything lands in GameBroker.

## Reporting back

Ask the user before creating the GitHub repo (suggested `thezigpc/venuebox-checkin`). When
0.1.0 is published, reply to "GameBroker Session" with the version, commit, publish run,
tests and any SDK requests. Expected SDK requests:
- a member/identity API in core;
- a gateway header marking requests from the box's own screens.

**When testing on this PC:** check that ports are free first, and stop only the processes on
your own ports, never by name. Ask before installing on the box.
