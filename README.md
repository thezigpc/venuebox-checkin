# Venuebox Check-in

A check-in terminal for a Bar Games box. A patron walks up to a touch screen at the door or
the counter, types their phone number on a big keypad and taps **Check in**. The screen says
hello ("Welcome back, Sam! Visit 5") and resets for the next person.

It's an **app module** for the box (`kind: "app"`, id `checkin`, port 3016): the box hosts it,
themes it, signs staff in and keeps the venue's members. It also runs on its own for
development.

The people who check in are the venue's **members**. On a box (0.33.0 or newer) they belong to
the box, so its games and other apps can greet a member by name, and a POS connector such as
Clover can open their tab. Rewards, SMS sign-up and a member's own profile page come later.

## What it does

- **Kiosk** (`/kiosk`): the keypad, the number formatted for the venue's country as it's
  typed, and **Check in** once the number is valid. A first visit asks for a first name
  (optional). The welcome shows for a few seconds, then the keypad is back, empty. A
  half-typed number is cleared after 30 seconds with no taps.
- **PIN** (on a box): after checking in, a member can choose a PIN of 4 to 8 digits. From then
  on their number alone isn't enough: the kiosk asks for the PIN and says nothing about them
  until it's right. Five wrong tries lock it for 15 minutes. Staff can clear a forgotten PIN.
- **Link my phone** (on a box): the welcome offers a QR code. The phone that scans it becomes
  that member's, and every game and app on the box knows them from then on.
- **Phones can check in** (on a box, if staff turn it on): a patron on the venue's internet
  opens Check-in on their own phone and checks in there, so a venue doesn't need a kiosk. A
  phone on mobile data or away from the venue can't, and each phone gets 5 check-ins per 12
  hours. A second switch allows it only while the venue is open, by the opening hours set in
  the box admin under Venue (box 0.35.0), with a grace period staff choose before opening
  and after closing. Kiosks can always check in.
- **Kiosk look** (staff page): the keypad alone, or the venue's slides turning beside it (on
  the left or the right; up to 20 pictures, put in order, a few seconds each). The logo is one
  uploaded here or the venue's own, and with slides on but none uploaded, that side shows the
  logo large. Uploads are re-encoded, so nothing but the picture is kept.
- **Counter screen** (`/counter`, staff): a tablet behind the counter that shows each
  check-in as it happens, with the member's visits, points, tags and staff note. Staff change
  them right there: names, nickname, note, tags, birthday, ID checked, points, block, clear a
  PIN (on a box, which keeps the members). Staff put it on a touch screen from the box's TVs
  page ("Counter (staff)", a Venuebox app's screen too): that screen needs no password but can
  only do the counter's work (no full numbers, export or settings). The box admin links to it.
- **Otherwise only kiosks can check people in.**
  - A touch screen plugged into the box is a kiosk already. Put Check-in on it in the box
    admin; there's nothing to set up.
  - Any other screen (an iPad, a PC at the counter) is added by staff: "Add a kiosk" on the
    staff page gives a one-time link, and the same thing as an 8-digit code to type on the
    screen. That screen then holds a signed, long-lived cookie.
  - Any other screen says "This screen isn't set up as a check-in kiosk".
  - On a box the app is only for people at the venue: away from it, the box refuses the page.
- **Staff page** (`/admin`): today's check-ins with the count, members (search by the last 4
  digits or a name), kiosks (add, rename, revoke) and settings (how long before the same
  number counts as a new visit, the country, how long visits are kept, phone check-in and
  opening hours), and the kiosk's look.
- **Privacy:** numbers are stored in E.164 and shown masked (`(•••) •••-0142`). Staff reveal
  one member's number on purpose. Numbers and emails are never logged and never sent in an
  event. Staff can delete a member with their visits, and the owner can export members as a
  CSV. Old visits are deleted automatically.
- **Event:** each new visit sends `checked_in` with `{ visit, firstVisit }` to the box, so
  Tonight and Home Assistant can count arrivals.

## Where members are kept

| Where it runs | Members | PINs and phone links |
|---|---|---|
| A box whose venue allowed it (Settings → Members in the box admin) | The box, shared with its other apps | Yes |
| A box that hasn't allowed it yet, or a box before 0.33.0 | This app's own file | No |
| On its own (development) | This app's own file | No |

The first time the box allows it, the members the app kept move to the box by themselves.
After that the app doesn't go back to its own file: if the venue turns the access off, check-in
stops and the staff page says where to turn it on.

## Run it

```bash
npm install
npm run dev        # server on :3016, client on :5196
npm test
npm run build && npm start
```

Open `http://localhost:5196/admin`, set a staff password, add a kiosk and open its link.

On a box, staff install it from the Apps tab with this repository's address, then allow it
under Settings → Members. See [BARGAMES.md](BARGAMES.md) for the integration report and
[CLAUDE.md](CLAUDE.md) for the project notes (including how to try the box's screens, members
and PINs on the mock box).

## Data

Everything the app writes is in `DATA_DIR` (`/data` in the container, which the box includes in
its settings backup): `visits.log`, `kiosks.json`, `settings.json`, `admin.json`, and
`members.json` while the box doesn't keep the members. There are no secrets in this
repository; the kiosk signing secret is made on first run and stays in `kiosks.json`.
