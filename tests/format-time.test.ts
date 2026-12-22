import { describe, expect, it } from "vitest";
import { formatTime } from "@/lib/format-time";

describe("formatTime", () => {
  it("formats UTC timestamps in Asia/Kolkata 24-hour HH:mm", () => {
    expect(formatTime("2026-12-22T07:38:00.000Z")).toBe("13:08");
    expect(formatTime(new Date("2026-12-22T00:05:00.000Z"))).toBe("05:35");
  });
});
