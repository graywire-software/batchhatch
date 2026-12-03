// KWGT-style df(format, [date]) for filenames. This is a formatter, not an
// evaluator for arbitrary Kustom functions or JavaScript.
function dateContext(timestamp = Date.now(), locale = Intl.DateTimeFormat().resolvedOptions().locale) {
  const settings = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions();
  const language = new Intl.Locale(locale);
  const week = language.getWeekInfo?.() || language.weekInfo;
  return { timestamp, locale, hour12: settings.hour12, firstDay: week?.firstDay || 1 };
}
const pad = (value, width = 2) => String(value).padStart(width, '0');
function utcDay(year, month, day) {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  date.setUTCHours(0, 0, 0, 0);
  return date.getTime();
}
function daysInMonth(year, month) { return new Date(utcDay(year, month + 1, 0)).getUTCDate(); }
function isoWeek(date) {
  const thursday = new Date(utcDay(date.getFullYear(), date.getMonth(), date.getDate()));
  thursday.setUTCDate(thursday.getUTCDate() + 4 - (thursday.getUTCDay() || 7));
  return Math.ceil(((thursday.getTime() - utcDay(thursday.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
}
function shiftCalendar(date, unit, amount) {
  if (unit === 'y' || unit === 'M') {
    const day = date.getDate();
    date.setDate(1);
    if (unit === 'y') date.setFullYear(date.getFullYear() + amount);
    else date.setMonth(date.getMonth() + amount);
    date.setDate(Math.min(day, daysInMonth(date.getFullYear(), date.getMonth())));
  } else if (unit === 'd' || unit === 'w') date.setDate(date.getDate() + amount * (unit === 'w' ? 7 : 1));
  else date.setTime(date.getTime() + amount * ({ h: 3600000, m: 60000, s: 1000 })[unit]);
}
function parseDate(value, now) {
  const date = new Date(now);
  if (!value) return date;
  const tokens = [...value.matchAll(/([ar]?)(\d+)([yMwdhms])/g)];
  if (!tokens.length || tokens.map(token => token[0]).join('') !== value) throw new Error('Use a fixed date such as 2026y10M15d or an offset such as a1d or r2M in df().');
  const fields = {};
  const shifts = [];
  let direction = 0;
  for (const [, operator, number, unit] of tokens) {
    if (operator) direction = operator === 'a' ? 1 : -1;
    const amount = Number(number);
    if (!Number.isSafeInteger(amount) || amount > 1000000) throw new Error('The date value in df() is too large.');
    if (direction) shifts.push([unit, direction * amount]);
    else {
      if (unit === 'w' || Object.hasOwn(fields, unit)) throw new Error('Invalid fixed date in df().');
      fields[unit] = amount;
    }
  }
  const year = fields.y ?? date.getFullYear(), month = fields.M ?? date.getMonth() + 1;
  if (year < 1 || year > 9999 || month < 1 || month > 12) throw new Error('Invalid year or month in df().');
  const day = fields.d ?? Math.min(date.getDate(), daysInMonth(year, month - 1));
  const hour = fields.h ?? date.getHours(), minute = fields.m ?? date.getMinutes(), second = fields.s ?? date.getSeconds();
  if (day < 1 || day > daysInMonth(year, month - 1) || hour > 23 || minute > 59 || second > 59) throw new Error('Invalid day or time in df().');
  date.setFullYear(year, month - 1, day);
  date.setHours(hour, minute, second, date.getMilliseconds());
  for (const [unit, amount] of shifts) shiftCalendar(date, unit, amount);
  if (!Number.isFinite(date.getTime()) || date.getFullYear() < 1 || date.getFullYear() > 9999) throw new Error('The date in df() is outside years 1–9999.');
  return date;
}
function argumentsForDate(input) {
  const args = [];
  let start = 0, quote = '';
  for (let index = 0; index < input.length; index++) {
    const character = input[index];
    if (quote) {
      if (character === quote) {
        if (input[index + 1] === quote) index++;
        else quote = '';
      }
    } else if (character === '"' || character === "'") quote = character;
    else if (character === ',') { args.push(input.slice(start, index).trim()); start = index + 1; }
  }
  if (quote) throw new Error('Close the quoted text in df().');
  args.push(input.slice(start).trim());
  if (args.length > 2 || !args[0] || (args.length === 2 && !args[1])) throw new Error('Use df(format) or df(format, date).');
  // Kustom accepts quoted format/date arguments. Single quotes within the
  // format itself mark literal text (for example yyyy-MM-dd 'at' HH-mm).
  return args.map(value => value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1).replace(/""/g, '"') : value);
}
function formatDate(input, context = dateContext()) {
  const [format, value] = argumentsForDate(input);
  const date = parseDate(value, context.timestamp);
  const hour = date.getHours(), weekday = date.getDay() || 7;
  const localized = options => new Intl.DateTimeFormat(context.locale, { calendar: 'gregory', numberingSystem: 'latn', ...options }).format(date);
  const marker = () => new Intl.DateTimeFormat(context.locale, { hour: 'numeric', hour12: true }).formatToParts(date).find(part => part.type === 'dayPeriod')?.value || (hour < 12 ? 'AM' : 'PM');
  const autoHour = context.hour12 ? hour % 12 || 12 : hour;
  const codes = {
    y: () => date.getFullYear(), yy: () => pad(date.getFullYear() % 100), yyyy: () => pad(date.getFullYear(), 4),
    M: () => date.getMonth() + 1, MM: () => pad(date.getMonth() + 1), MMM: () => localized({ month: 'short' }), MMMM: () => localized({ month: 'long' }),
    d: () => date.getDate(), dd: () => pad(date.getDate()),
    E: () => localized({ weekday: 'short' }), EE: () => localized({ weekday: 'short' }), EEE: () => localized({ weekday: 'short' }), EEEE: () => localized({ weekday: 'long' }),
    D: () => 1 + (utcDay(date.getFullYear(), date.getMonth(), date.getDate()) - utcDay(date.getFullYear(), 0, 1)) / 86400000,
    DDD: () => pad(codes.D(), 3), w: () => isoWeek(date), ww: () => pad(isoWeek(date)),
    e: () => (weekday - context.firstDay + 7) % 7 + 1, f: () => weekday,
    F: () => Math.ceil(date.getDate() / 7), o: () => daysInMonth(date.getFullYear(), date.getMonth()),
    h: () => autoHour, hh: () => pad(autoHour), H: () => hour, HH: () => pad(hour),
    k: () => context.hour12 ? hour % 12 : hour || 24, kk: () => pad(codes.k()),
    m: () => date.getMinutes(), mm: () => pad(date.getMinutes()), s: () => date.getSeconds(), ss: () => pad(date.getSeconds()),
    a: () => context.hour12 ? marker() : '', A: marker,
    S: () => Math.floor(date.getTime() / 1000), Z: () => -date.getTimezoneOffset() * 60,
    z: () => new Intl.DateTimeFormat(context.locale, { timeZoneName: 'short' }).formatToParts(date).find(part => part.type === 'timeZoneName').value,
    zzzz: () => new Intl.DateTimeFormat(context.locale, { timeZoneName: 'long' }).formatToParts(date).find(part => part.type === 'timeZoneName').value,
    W: () => `${pad(autoHour)}:${pad(date.getMinutes())}`
  };
  let result = '', literal = false;
  for (let index = 0; index < format.length;) {
    const character = format[index];
    if (character === "'") {
      if (format[index + 1] === "'") { result += "'"; index += 2; }
      else { literal = !literal; index++; }
    } else if (!literal && /[A-Za-z]/.test(character)) {
      let end = index + 1;
      while (format[end] === character) end++;
      const token = format.slice(index, end);
      if (!codes[token]) throw new Error(`Unsupported df() date code: ${token}. Put literal words in single quotes.`);
      result += codes[token](); index = end;
    } else { result += character; index++; }
  }
  if (literal) throw new Error('Close the quoted text in df().');
  return result;
}
module.exports = { dateContext, formatDate };
