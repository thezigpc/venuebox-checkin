import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { cleanFirstName, dayStart, DEFAULT_SETTINGS, formatNational, formatTyping, isCountry, last4, maskPhone, mergeSettings, parsePhone, settingsFromStored } from "../src/index.js";

describe("parsing a typed number", () => {
  test("a US number becomes E.164", () => {
    assert.equal(parsePhone("8285550142"), "+18285550142");
    assert.equal(parsePhone("(828) 555-0142", "US"), "+18285550142");
    assert.equal(parsePhone("18285550142", "US"), "+18285550142");
  });

  test("incomplete, too long and impossible numbers are refused", () => {
    for (const bad of ["", "828", "828555014", "82855501422", "1234567890", "0000000000", "abc", "99999999999999999999"]) {
      assert.equal(parsePhone(bad, "US"), null, bad);
    }
  });

  test("the venue's country decides how digits are read", () => {
    assert.equal(parsePhone("07400123456", "GB"), "+447400123456");
    assert.equal(parsePhone("0412345678", "AU"), "+61412345678");
    assert.equal(parsePhone("07400123456", "US"), null);
    assert.equal(parsePhone("8285550142", "XX"), null);
  });

  test("a Canadian number typed at a US venue keeps working (same dialing plan)", () => {
    assert.equal(parsePhone("4165550142", "US"), "+14165550142");
  });
});

describe("showing a number", () => {
  test("formatted as it's typed", () => {
    assert.equal(formatTyping("", "US"), "");
    assert.equal(formatTyping("828", "US"), "(828)");
    assert.equal(formatTyping("828555", "US"), "(828) 555");
    assert.equal(formatTyping("8285550142", "US"), "(828) 555-0142");
    assert.equal(formatTyping("07400123456", "GB"), "07400 123456");
  });

  test("every typed digit stays visible, even past a full number", () => {
    for (const d of ["82855501429", "828555014299999", "0", "00", "1", "111111111111"]) {
      assert.equal(formatTyping(d, "US").replace(/\D/g, ""), d, d);
    }
  });

  test("national format and the last four", () => {
    assert.equal(formatNational("+18285550142"), "(828) 555-0142");
    assert.equal(formatNational("+447400123456"), "07400 123456");
    assert.equal(last4("+18285550142"), "0142");
  });

  test("masked: only the last four digits show", () => {
    assert.equal(maskPhone("+18285550142"), "(•••) •••-0142");
    assert.equal(maskPhone("+447400123456"), "••••• ••3456");
    assert.equal(maskPhone("+18285550142").replace(/\D/g, ""), "0142");
  });

  test("countries", () => {
    assert.equal(isCountry("US"), true);
    assert.equal(isCountry("us"), false);
    assert.equal(isCountry("ZZ"), false);
    assert.equal(isCountry(undefined), false);
  });
});

describe("first names", () => {
  test("optional, trimmed, letters of any alphabet", () => {
    assert.deepEqual(cleanFirstName(undefined), { ok: true, value: "" });
    assert.deepEqual(cleanFirstName("   "), { ok: true, value: "" });
    assert.deepEqual(cleanFirstName("  Sam  "), { ok: true, value: "Sam" });
    assert.deepEqual(cleanFirstName("Mary  Ann"), { ok: true, value: "Mary Ann" });
    for (const ok of ["José", "O'Neil", "Anne-Marie", "Łukasz", "美咲", "J.R."]) assert.equal(cleanFirstName(ok).ok, true, ok);
  });

  test("no digits, symbols, links or essays", () => {
    for (const bad of ["Sam1", "=cmd()", "<b>Sam</b>", "sam@x.com", "http://x", "-Sam", "A".repeat(25), 42]) assert.equal(cleanFirstName(bad).ok, false, String(bad));
  });
});

describe("settings", () => {
  test("defaults: 4 hours, US, 365 days", () => {
    assert.deepEqual(DEFAULT_SETTINGS, { name: "", repeatWindowHours: 4, country: "US", retentionDays: 365, phoneCheckIn: false, hoursOnly: false, hoursEarlyMin: 0, hoursLateMin: 0, layout: "keypad", slideSeconds: 8, showLogo: true, showName: true });
  });

  test("a patch is range-checked", () => {
    const ok = mergeSettings(DEFAULT_SETTINGS, { repeatWindowHours: 12, country: "GB", retentionDays: 90, phoneCheckIn: false, hoursOnly: false, hoursEarlyMin: 0, hoursLateMin: 0, layout: "keypad", slideSeconds: 8, showLogo: true, showName: true });
    assert.deepEqual(ok.ok && ok.value, { name: "", repeatWindowHours: 12, country: "GB", retentionDays: 90, phoneCheckIn: false, hoursOnly: false, hoursEarlyMin: 0, hoursLateMin: 0, layout: "keypad", slideSeconds: 8, showLogo: true, showName: true });
    for (const bad of [{ repeatWindowHours: 0 }, { repeatWindowHours: 25 }, { repeatWindowHours: 1.5 }, { retentionDays: 29 }, { retentionDays: 5000 }, { country: "Narnia" }, { name: 5 }, { phoneCheckIn: "yes" }, null, []]) {
      assert.equal(mergeSettings(DEFAULT_SETTINGS, bad).ok, false, JSON.stringify(bad));
    }
  });

  test("a damaged settings file falls back field by field", () => {
    assert.deepEqual(settingsFromStored({ repeatWindowHours: 999, country: "CA", junk: 1 }), { ...DEFAULT_SETTINGS, country: "CA" });
    assert.deepEqual(settingsFromStored("nope"), DEFAULT_SETTINGS);
  });
});

describe("the venue's day starts at 4 AM", () => {
  const at = (iso: string) => Date.parse(iso);
  test("evening: today's 4 AM", () => {
    // 9 PM in New York (UTC-5 in November) → 4 AM the same day.
    assert.equal(dayStart(at("2026-11-27T02:00:00Z"), "America/New_York"), at("2026-11-26T09:00:00Z"));
  });
  test("after midnight it's still last night", () => {
    // 1:30 AM in New York → 4 AM the day before.
    assert.equal(dayStart(at("2026-11-27T06:30:00Z"), "America/New_York"), at("2026-11-26T09:00:00Z"));
  });
  test("at 4 AM a new day starts", () => {
    assert.equal(dayStart(at("2026-11-27T09:00:00Z"), "America/New_York"), at("2026-11-27T09:00:00Z"));
    assert.equal(dayStart(at("2026-11-27T08:59:59Z"), "America/New_York"), at("2026-11-26T09:00:00Z"));
  });
  test("other zones, and an unknown zone doesn't throw", () => {
    assert.equal(dayStart(at("2026-11-27T02:00:00Z"), "Pacific/Auckland"), at("2026-11-26T15:00:00Z"));
    assert.equal(typeof dayStart(at("2026-11-27T02:00:00Z"), "Not/AZone"), "number");
  });
});
