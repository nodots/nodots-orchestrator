// Time texts for the UI (G0.9): how long ago an instant was, and the instant
// in the reader's own locale and time zone.

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// An instant as epoch milliseconds, from a Date, a number or a timestamp
// string (the read model's ISO 8601), or NaN. null, undefined and '' are NaN,
// not the epoch.
function ms(at) {
  if (at instanceof Date) return at.getTime();
  if (typeof at === 'number') return at;
  if (typeof at === 'string' && at !== '') return Date.parse(at);
  return NaN;
}

// How long before now `at` was: "just now" under a minute, then "5 min ago",
// "3 h ago", "2 d ago", each rounded down. A time ahead of now, which is a
// skewed clock, is "just now". null when either instant does not parse: the
// caller shows no time, never a made-up one.
export function relativeTime(at, now = Date.now()) {
  const elapsed = ms(now) - ms(at);
  if (Number.isNaN(elapsed)) return null;
  if (elapsed < MINUTE) return 'just now';
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} h ago`;
  return `${Math.floor(elapsed / DAY)} d ago`;
}

// The date and time of `at` in a locale and time zone; with neither, the
// runtime's own, which in a browser is the reader's. null when `at` does not
// parse.
export function localTime(at, { locale, timeZone } = {}) {
  const t = ms(at);
  if (Number.isNaN(t)) return null;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(t));
}
