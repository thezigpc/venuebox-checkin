// What travels between the server and the pages. Full phone numbers and emails appear in
// exactly one place: RevealedContact, which staff ask for on purpose.

import type { KioskLayout, Settings } from "./settings.js";

/** What the kiosk shows besides the keypad. Images are served from /api/media (not personal). */
export interface KioskLook {
  layout: KioskLayout;
  slideSeconds: number;
  /** Slide ids, in order: /api/media/slides/<id>.jpg. */
  slides: string[];
  /** The logo uploaded in Check-in: /api/media/logo/<id>.png. Null: the venue's, if any. */
  logo: string | null;
  showLogo: boolean;
  showName: boolean;
}

/** A slide or the logo, as the staff page lists them. */
export interface MediaItem {
  id: string;
  width: number;
  height: number;
  addedAt: string;
}

export interface MediaList {
  slides: MediaItem[];
  logo: MediaItem | null;
  maxSlides: number;
  maxUploadMb: number;
}

export interface PublicConfig {
  gameName: string;
}

/** What a screen learns about itself. `kiosk` is null on a screen that isn't set up. */
export interface KioskState {
  kiosk: { name: string; /** One of the box's own screens: trusted with no setup code. */ boxScreen: boolean } | null;
  /**
   * Whether this device may check people in without being a kiosk: a phone at the venue, when
   * staff turned that on. "off": not turned on. "off-site": not on the venue's internet (or
   * not on a box). "closed": outside the venue's hours.
   */
  phone: { allowed: true } | { allowed: false; reason: "off" | "off-site" | "closed" };
  gameName: string;
  country: string;
  /** The client build the server is serving: a kiosk left on for weeks reloads when it changes. */
  build: string;
  look: KioskLook;
}

export type CheckInResponse =
  | {
      ok: true;
      /** "already": the same number within the repeat window; no new visit. */
      result: "welcome" | "already";
      firstVisit: boolean;
      /** Which visit this is for the member (1 on the first). */
      visit: number;
      firstName: string;
      /** Lets this kiosk finish this check-in for a few minutes: the name, a PIN, a phone link. */
      token: string;
      /** A brand-new member: ask their first name (once). */
      askName: boolean;
      /** The member has no PIN and the box keeps PINs: offer to set one. */
      canSetPin: boolean;
      /** The box can link the patron's phone to them (a QR to scan; on their own phone, a link to open). */
      canLinkPhone: boolean;
    }
  | {
      ok: false;
      /** "pin-needed": ask for the member's PIN and send the number again with it. */
      code?: "invalid" | "not-kiosk" | "slow-down" | "pin-needed" | "pin-wrong" | "pin-locked" | "blocked" | "unavailable" | "closed";
      error: string;
    };

export interface StaffCheckIn {
  at: string;
  memberId: string;
  firstName: string;
  /** The masked phone, or the masked email of a member with no phone. */
  contactMasked: string;
  visit: number;
  firstVisit: boolean;
}

export interface Today {
  /** When "today" started (4 AM venue time). */
  since: string;
  count: number;
  checkIns: StaffCheckIn[];
}

export type ContactConsent = "none" | "pending" | "yes";

export interface StaffMember {
  id: string;
  firstName: string;
  nickname?: string;
  contactMasked: string;
  firstSeen: string;
  lastSeen: string;
  visitCount: number;
  smsConsent: ContactConsent;
  points: number;
  hasPin: boolean;
  blocked: boolean;
}

/** One member as the counter screen shows them: everything staff may see and change. */
export interface StaffMemberDetail extends StaffMember {
  handle?: string;
  note: string;
  tags: string[];
  birthday: { month: number; day: number } | null;
  /** When staff last saw ID; null if never. */
  ageCheckedAt: string | null;
  blockedReason: string;
  /** Their last visits kept here (retention applies), newest first. */
  recentVisits: { at: string; visit: number }[];
  /** Changes to their points, newest first (the box keeps the last 50). */
  pointsLog: { at: string; delta: number; note?: string; by: string }[];
  /** "name": the app keeps the members itself, so only the first name can change here. */
  editable: "all" | "name";
}

/**
 * Something that just happened, for the counter screen: member ids only, never a number.
 * "checkin": a kiosk or phone checked them in ("already": the same visit again).
 * "updated": their record changed (a first name typed at the kiosk, a PIN, staff's edits).
 * "removed": deleted.
 */
export interface LiveEvent {
  seq: number;
  kind: "checkin" | "updated" | "removed";
  memberId: string;
  at: string;
  result?: "welcome" | "already";
  visit?: number;
  firstVisit?: boolean;
  /** The kiosk's name, or "Phone". */
  station?: string;
}

/** `run` changes when the server restarts; `seq` is the newest event's number. */
export interface LiveFeed {
  run: string;
  seq: number;
  events: LiveEvent[];
}

export interface MemberSearch {
  total: number;
  members: StaffMember[];
}

export interface RevealedContact {
  /** The number as people write it; "" for a member with only an email. */
  phone: string;
  e164: string;
  email: string;
}

export interface StaffKiosk {
  id: string;
  name: string;
  createdAt: string;
  lastCheckInAt: string | null;
}

/** A kiosk staff added that no screen has opened yet. */
export interface StaffKioskInvite {
  id: string;
  name: string;
  expiresAt: string;
}

/** Shown once, when staff add a kiosk: the link and the code for that one screen. */
export interface NewKioskInvite extends StaffKioskInvite {
  /** The path to open on the screen, with the one-time token: "/kiosk?setup=…". */
  path: string;
  /** The same thing as digits, to type on a screen that can't open a link. */
  code: string;
}

export interface KioskList {
  kiosks: StaffKiosk[];
  invites: StaffKioskInvite[];
}

export interface AdminState {
  settings: Settings;
  counts: { members: number; visits: number; kiosks: number };
  onBox: boolean;
  /** Where members are kept: the box (shared with every app) or this app's own file. */
  members: "box" | "local";
  /** Set when members can't be reached (the venue turned the app's access off, or the box isn't answering). */
  membersProblem: string | null;
  /** The venue's country from the box, when the country setting follows it. */
  countryFromVenue: boolean;
  /** The venue's opening hours in the box admin: set, not set yet, or a box too old to have them. */
  venueHours: "set" | "unset" | "unsupported";
}
