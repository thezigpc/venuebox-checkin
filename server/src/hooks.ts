// SEAM (for later): what happens in this app after someone checks in. Nothing is registered yet.
//
// Planned listeners, each its own CheckInHooks:
//   - rewards: points per visit, "10th visit free" (bg.members.award; reads visit.n);
//   - SMS: a welcome text, only when member.consent.sms.status === "yes".
// A POS (Clover, Square) is NOT one of these: a connector is its own module and hears
// check-ins from the box (docs/MEMBERS.md in the platform).
//
// A hook runs after the visit is saved and after the kiosk has its answer. It can't change
// the check-in or slow it down, and a hook that throws is logged and ignored.

import { log } from "@bargames/gamekit/server";
import type { Member } from "./members.js";
import type { Visit } from "./visits.js";

export interface CheckInHooks {
  /** Called once per new visit (not when the same number checks in again within the window). */
  onCheckIn(member: Readonly<Member>, visit: Readonly<Visit>): void | Promise<void>;
}

export function runHooks(hooks: readonly CheckInHooks[], member: Member, visit: Visit): void {
  for (const hook of hooks) {
    void Promise.resolve()
      .then(() => hook.onCheckIn(member, visit))
      .catch((err: unknown) => log.warn("hooks", "check-in hook failed", { err: String(err), memberId: member.id }));
  }
}
