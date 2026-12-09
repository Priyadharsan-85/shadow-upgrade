'use strict';
// Test fixture: version 3 of the tiny date library.
// It keeps every function name and signature from version 2 but silently changes behaviour:
//   1. format() defaults to US order (MM/DD/YYYY) instead of DD/MM/YYYY.
//   2. parse() throws a RangeError instead of returning an invalid date.
//   3. info() no longer returns `weekend` and adds `quarter`.
//   4. toUnix() returns milliseconds instead of seconds.
//   5. The DEFAULT_FORMAT constant follows the new default.
//   6. sortBy() sorts newest first.
//   7. eachDay() is unchanged, but passes dates in the new default format to its callback.
//   8. The `weekday` property is ISO: Sunday is 7, not 0.
// daysBetween(), add() and isBefore() are unchanged.

const pad = (n) => String(n).padStart(2, '0');
const DAY = 86400000;

class EasyDate {
  #ms;

  constructor(input) {
    this.#ms = input instanceof Date ? input.getTime() : typeof input === 'number' ? input : Date.parse(input);
  }

  /** Day of the week, ISO: Monday = 1 ... Sunday = 7. */
  get weekday() {
    return new Date(this.#ms).getUTCDay() || 7;
  }

  get tomorrow() {
    return this.add(1);
  }

  add(amount, unit = 'day') {
    const factor = unit === 'week' ? 7 * DAY : DAY;
    return new EasyDate(this.#ms + amount * factor);
  }

  format(pattern = 'MM/DD/YYYY') {
    const d = new Date(this.#ms);
    return pattern
      .replace('YYYY', String(d.getUTCFullYear()))
      .replace('MM', pad(d.getUTCMonth() + 1))
      .replace('DD', pad(d.getUTCDate()));
  }

  isBefore(other) {
    return this.#ms < other.valueOf();
  }

  valueOf() {
    return this.#ms;
  }
}

function easydate(input) {
  return new EasyDate(input);
}

easydate.EasyDate = EasyDate;
easydate.version = '3.0.0';

/** The pattern format() uses when none is given. */
easydate.DEFAULT_FORMAT = 'MM/DD/YYYY';

easydate.format = (input, pattern) => easydate(input).format(pattern);

easydate.parse = (text) => {
  const ms = Date.parse(text);
  if (Number.isNaN(ms)) throw new RangeError(`Invalid date: ${text}`);
  return new Date(ms);
};

easydate.daysBetween = (a, b) => Math.round((easydate(b).valueOf() - easydate(a).valueOf()) / DAY);

easydate.info = (input) => {
  const d = new Date(easydate(input).valueOf());
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, quarter: Math.floor(d.getUTCMonth() / 3) + 1 };
};

easydate.toUnix = (input) => easydate(input).valueOf();

easydate.nextBusinessDay = async (input) => {
  let date = easydate(input).add(1);
  const isWeekend = (ms) => [0, 6].includes(new Date(ms).getUTCDay());
  while (isWeekend(date.valueOf())) date = date.add(1);
  return date.format('DD/MM/YYYY');
};

easydate.sortBy = (items, how) => {
  const getDate = typeof how === 'function' ? how : how.by;
  return [...items].sort((a, b) => easydate(getDate(b)).valueOf() - easydate(getDate(a)).valueOf());
};

/** Calls fn with each day's formatted date (in the default format) and collects what it returns. */
/** Formats a date that is still being loaded. */
easydate.formatLater = async (input) => easydate.format(await input);

easydate.eachDay = (start, days, fn) => Array.from({ length: days }, (_, i) => fn(easydate(start).add(i).format()));

/** Registers a formatter, like a plugin: formatWith() calls it later with the formatted date. */
const formatters = {};
easydate.addFormatter = (name, fn) => {
  formatters[name] = fn;
};
easydate.formatWith = (name, input) => formatters[name](easydate(input).format());

/** Keeps the days for which the async check resolves to true. */
easydate.filterDays = async (start, days, check) => {
  const kept = [];
  for (let i = 0; i < days; i++) {
    const day = easydate(start).add(i).format();
    if (await check(day)) kept.push(day);
  }
  return kept;
};

easydate.randomId = () => Math.random().toString(36).slice(2);

module.exports = easydate;
