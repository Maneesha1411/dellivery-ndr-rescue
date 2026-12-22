const IST_TIME_FORMATTER = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const IST_DATE_TIME_FORMATTER = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/**
 * Formats a Date or ISO string in IST (Asia/Kolkata), 24-hour clock (HH:mm),
 * identically on server (UTC) and browser.
 */
export function formatTime(input: Date | string): string {
  const date = input instanceof Date ? input : new Date(input);
  return IST_TIME_FORMATTER.format(date);
}

export function formatDateTime(input: Date | string): string {
  const date = input instanceof Date ? input : new Date(input);
  return IST_DATE_TIME_FORMATTER.format(date);
}
