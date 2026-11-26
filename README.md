# Venuebox Check-in

A check-in terminal for a Bar Games box. A patron walks up to a touch screen at the door or
the counter, types their phone number on a big keypad and taps **Check in**. The screen says
hello ("Welcome back, Sam! Visit 5") and resets for the next person.

It's an **app module** for the box (`kind: "app"`, id `checkin`, port 3016): the box hosts it,
themes it and signs staff in. It also runs on its own for development.

This is version 0.1.0, the first slice of a bigger plan. Rewards, a Clover tab that opens on
check-in, SMS sign-up and member profiles come later; the places they plug in are marked
`SEAM` in the code.

## What it does

- **Kiosk** (`/kiosk`): the keypad, the number formatted for the venue's country as it's
  typed, and **Check in** once the number is valid. A first visit asks for a first name
  (optional). The welcome shows for 5 seconds, then the keypad is back, empty. A half-typed
  number is cleared after 30 seconds with no taps.
- **Only kiosks can check people in.** The pages are on the public internet, so staff add each
  kiosk by hand: "Add a kiosk" on the staff page gives a one-time link (and the same thing as
  an 8-digit code to type on the screen). That screen then holds a signed, long-lived cookie.
  Any other screen says "This screen isn't set up as a check-in kiosk".
- **Staff page** (`/admin`): today's check-ins with the count, members (search by the last 4
  digits or a first name), kiosks (add, rename, revoke) and settings (how long before the same
  number counts as a new visit, the country, how long visits are kept).
- **Privacy:** numbers are stored in E.164 and shown masked (`(•••) •••-0142`). Staff reveal
  one member's number on purpose. Numbers are never logged and never sent in an event. Staff
  can delete a member with their visits, and the owner can export members as a CSV. Old visits
  are deleted automatically.
- **Event:** each new visit sends `x-checkin-checked-in` with `{ visit, firstVisit }` to the
  box, so Tonight and Home Assistant can count arrivals.

## Run it

```bash
npm install
npm run dev        # server on :3016, client on :5196
npm test
npm run build && npm start
```

Open `http://localhost:5196/admin`, set a staff password, add a kiosk and open its link.

On a box, staff install it from the Apps tab with this repository's address. See
[BARGAMES.md](BARGAMES.md) for the integration report and [CLAUDE.md](CLAUDE.md) for the
project notes.

## Data

Everything is in `DATA_DIR` (`/data` in the container, which the box includes in its settings
backup): `members.json`, `visits.log`, `kiosks.json`, `settings.json`, `admin.json`. There are
no secrets in this repository; the kiosk signing secret is made on first run and stays in
`kiosks.json`.
