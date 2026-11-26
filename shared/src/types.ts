// What travels between the server and the pages. Full phone numbers appear in exactly one
// place: RevealedPhone, which staff ask for on purpose.

import type { Settings } from "./settings.js";

export interface PublicConfig {
  gameName: string;
}

/** What a screen learns about itself. `kiosk` is null on a screen that isn't set up. */
export interface KioskState {
  kiosk: { name: string } | null;
  gameName: string;
  country: string;
  /** The client build the server is serving: a kiosk left on for weeks reloads when it changes. */
  build: string;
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
      /** First visit only: lets this kiosk add the first name, once, for a few minutes. */
      nameToken?: string;
    }
  | { ok: false; code?: "invalid" | "not-kiosk" | "slow-down"; error: string };

export interface StaffCheckIn {
  at: string;
  memberId: string;
  firstName: string;
  phoneMasked: string;
  visit: number;
  firstVisit: boolean;
}

export interface Today {
  /** When "today" started (4 AM venue time). */
  since: string;
  count: number;
  checkIns: StaffCheckIn[];
}

export type SmsConsent = "none" | "pending" | "yes";

export interface StaffMember {
  id: string;
  firstName: string;
  phoneMasked: string;
  firstSeen: string;
  lastSeen: string;
  visitCount: number;
  smsConsent: SmsConsent;
}

export interface MemberSearch {
  total: number;
  members: StaffMember[];
}

export interface RevealedPhone {
  phone: string;
  e164: string;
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
}
