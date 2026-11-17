/**
 * Reads a proposed schedule from the request by rule ("every 15 minutes",
 * "hourly", "every morning"). It is only a proposal: a person approves it with
 * the tool, and the passport shows it.
 */
export type Schedule = { everyMinutes: number; text: string };

const UNITS: Record<string, number> = { minute: 1, min: 1, hour: 60, hr: 60, day: 1440 };

export function parseSchedule(request: string): Schedule | undefined {
  const r = request.toLowerCase();
  const n = /\bevery\s+(\d{1,4})\s*(minute|min|hour|hr|day)s?\b/.exec(r);
  if (n) {
    const every = Number(n[1]) * UNITS[n[2]];
    if (every >= 1) return { everyMinutes: every, text: `every ${n[1]} ${n[2].startsWith("min") ? "minutes" : n[2].startsWith("h") ? "hours" : "days"}`.replace(/^every 1 (\w+)s$/, "every $1") };
  }
  if (/\b(every|each)\s+(minute)\b/.test(r)) return { everyMinutes: 1, text: "every minute" };
  if (/\b(hourly|every hour|each hour)\b/.test(r)) return { everyMinutes: 60, text: "every hour" };
  if (/\b(daily|every day|each day|every morning|each morning|every evening|every night)\b/.test(r)) return { everyMinutes: 1440, text: "every day" };
  if (/\b(weekly|every week)\b/.test(r)) return { everyMinutes: 10080, text: "every week" };
  return undefined;
}
