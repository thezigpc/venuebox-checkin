// HTTP helpers. Paths are written from the root ("/api/...") and go through bgUrl, which adds
// the prefix the page runs under on a box or behind a proxy ("/checkin/api/..."; SDK 0.10.0).
//
// The kiosk's identity is an HttpOnly cookie the browser sends by itself (same origin); the
// staff pages use a bearer token kept in localStorage.

import { bgUrl } from "@bargames/sdk/client";
import type { AdminState, CheckInResponse, KioskList, KioskState, LiveFeed, MediaList, MemberEdit, MemberSearch, StaffMemberDetail, NewKioskInvite, PublicConfig, RevealedContact, Settings, StaffKiosk, Today } from "@checkin/shared";

const TOKEN_KEY = "checkin.staffToken";

export function getToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setToken(token: string): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage blocked: signed in until reload */
  }
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: Record<string, unknown> | null = null,
  ) {
    super(message);
  }
}

async function send(method: string, path: string, body?: unknown, staff = true): Promise<Response> {
  const headers: Record<string, string> = {};
  const token = staff ? getToken() : "";
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  try {
    return await fetch(bgUrl(path), { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store", credentials: "same-origin" });
  } catch {
    throw new ApiError("Can't reach the server. Check the connection and try again.", 0);
  }
}

async function request<T>(method: string, path: string, body?: unknown, staff = true): Promise<T> {
  const res = await send(method, path, body, staff);
  const json = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
  if (!res.ok) throw new ApiError(json?.error ?? `The server answered ${res.status}.`, res.status, json);
  return json as T;
}

export interface AuthStatus {
  setupNeeded: boolean;
  configured: boolean;
  broken: boolean;
  authenticated: boolean;
  minPasswordLength: number;
  /** On a box: the box's admin password signs in; show the sign-in form first. */
  venueLogin?: boolean;
  /** Whether a separate password may be set now. False on a box unless staff. */
  setupAllowed?: boolean;
}

/** The kiosk's slides and logo (public: the venue's posters). */
export const slideUrl = (id: string) => bgUrl(`/api/media/slides/${id}.jpg`);
export const logoUrl = (id: string) => bgUrl(`/api/media/logo/${id}.png`);

/** Sends an image file as it is; the server checks and re-encodes it. */
async function upload(path: string, file: File): Promise<MediaList> {
  let res: Response;
  try {
    res = await fetch(bgUrl(path), {
      method: "POST",
      headers: { authorization: `Bearer ${getToken()}`, "content-type": file.type || "application/octet-stream" },
      body: file,
      cache: "no-store",
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError("Can't reach the server. Check the connection and try again.", 0);
  }
  const json = (await res.json().catch(() => null)) as (MediaList & { error?: string }) | null;
  if (!res.ok || !json) throw new ApiError(json?.error ?? `The server answered ${res.status}.`, res.status);
  return json;
}

/** The kiosk's calls: no staff token, only the kiosk cookie. */
export const kioskApi = {
  me: (renew = false) => request<KioskState>("GET", `/api/kiosk/me${renew ? "?renew=1" : ""}`, undefined, false),
  claim: (by: { token: string } | { code: string }) => request<{ kiosk: { name: string; boxScreen: boolean } }>("POST", "/api/kiosk/claim", by, false),
  /** A refusal (not a phone number, a PIN needed, slow down, not a kiosk) comes back as a value, not a throw. */
  async checkIn(number: string, pin?: string): Promise<CheckInResponse> {
    const res = await send("POST", "/api/kiosk/checkin", pin ? { number, pin } : { number }, false);
    const json = (await res.json().catch(() => null)) as CheckInResponse | null;
    if (json && typeof json.ok === "boolean") return json;
    throw new ApiError(`The server answered ${res.status}.`, res.status);
  },
  // What the kiosk may add to the check-in it just made, with that check-in's token.
  name: (token: string, firstName: string) => request<{ firstName: string }>("POST", "/api/kiosk/name", { token, firstName }, false),
  setPin: (token: string, pin: string) => request<{ ok: true }>("POST", "/api/kiosk/pin", { token, pin }, false),
  link: (token: string) => request<{ url: string }>("POST", "/api/kiosk/link", { token }, false),
  done: (token: string) => request<{ ok: true }>("POST", "/api/kiosk/done", { token }, false),
};

/**
 * The counter screen's calls (/api/counter): signed-in staff, or a box screen staff gave the
 * "counter" view (the box vouches for it; no password on the device).
 */
export const counterApi = {
  me: () => request<{ access: "staff" | "screen" | null }>("GET", "/api/counter/me"),
  today: () => request<Today>("GET", "/api/counter/today"),
  members: (q: string) => request<MemberSearch>("GET", `/api/counter/members?q=${encodeURIComponent(q)}`),
  member: (id: string) => request<StaffMemberDetail>("GET", `/api/counter/members/${id}`),
  editMember: (id: string, edit: MemberEdit) => request<StaffMemberDetail>("PATCH", `/api/counter/members/${id}`, edit),
  changePoints: (id: string, points: number, note: string) => request<StaffMemberDetail>("POST", `/api/counter/members/${id}/points`, { points, note }),
  clearPin: (id: string) => request<{ ok: true }>("DELETE", `/api/counter/members/${id}/pin`),
  live: (run: string, after: number, signal: AbortSignal) => api.live(run, after, signal),
};

export const api = {
  config: () => request<PublicConfig>("GET", "/api/config"),

  status: () => request<AuthStatus>("GET", "/api/admin/status"),
  setup: (password: string) => request<{ token: string }>("POST", "/api/admin/setup", { password }),
  login: (password: string) => request<{ token: string }>("POST", "/api/admin/login", { password }),
  logout: () => request("POST", "/api/admin/logout", {}),

  today: () => request<Today>("GET", "/api/admin/today"),
  members: (q: string) => request<MemberSearch>("GET", `/api/admin/members?q=${encodeURIComponent(q)}`),
  reveal: (id: string) => request<RevealedContact>("POST", `/api/admin/members/${id}/reveal`, {}),
  clearPin: (id: string) => request<{ ok: true }>("DELETE", `/api/admin/members/${id}/pin`),
  /** Waits (up to 20 s on the server) for check-ins and changes after `after`. */
  async live(run: string, after: number, signal: AbortSignal): Promise<LiveFeed> {
    let res: Response;
    try {
      res = await fetch(bgUrl(`/api/counter/live?run=${encodeURIComponent(run)}&after=${after}`), { headers: { authorization: `Bearer ${getToken()}` }, cache: "no-store", credentials: "same-origin", signal });
    } catch (err) {
      if (signal.aborted) throw err;
      throw new ApiError("Can't reach the server.", 0);
    }
    const json = (await res.json().catch(() => null)) as (LiveFeed & { error?: string }) | null;
    if (!res.ok || !json) throw new ApiError(json?.error ?? `The server answered ${res.status}.`, res.status);
    return json;
  },
  deleteMember: (id: string) => request<{ visitsRemoved: number }>("DELETE", `/api/admin/members/${id}`),
  /** The members CSV, as a file to save. */
  async exportMembers(): Promise<{ blob: Blob; filename: string }> {
    const res = await send("POST", "/api/admin/export", { confirm: "export" });
    if (!res.ok) {
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new ApiError(json?.error ?? `The server answered ${res.status}.`, res.status);
    }
    const filename = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "members.csv";
    return { blob: await res.blob(), filename };
  },

  kiosks: () => request<KioskList>("GET", "/api/admin/kiosks"),
  addKiosk: (name: string) => request<{ invite: NewKioskInvite }>("POST", "/api/admin/kiosks", { name }),
  cancelInvite: (id: string) => request<KioskList>("DELETE", `/api/admin/kiosks/invites/${id}`),
  renameKiosk: (id: string, name: string) => request<{ kiosk: StaffKiosk }>("PUT", `/api/admin/kiosks/${id}`, { name }),
  revokeKiosk: (id: string) => request<KioskList>("DELETE", `/api/admin/kiosks/${id}`),

  media: () => request<MediaList>("GET", "/api/admin/media"),
  uploadSlide: (file: File) => upload("/api/admin/media/slides", file),
  uploadLogo: (file: File) => upload("/api/admin/media/logo", file),
  orderSlides: (ids: string[]) => request<MediaList>("PUT", "/api/admin/media/slides/order", { ids }),
  deleteSlide: (id: string) => request<MediaList>("DELETE", `/api/admin/media/slides/${id}`),
  deleteLogo: () => request<MediaList>("DELETE", "/api/admin/media/logo"),

  state: () => request<AdminState>("GET", "/api/admin/state"),
  saveSettings: (patch: Partial<Settings>) => request<{ value: Settings }>("PUT", "/api/admin/settings", patch),
};
