'use strict';
// Test fixture: version 2 of a tiny date library. All dates are UTC so tests are deterministic.

const pad = (n) => String(n).padStart(2, '0');
const DAY = 86400000;

class EasyDate {
  #ms;

  constructor(input) {
    this.#ms = input instanceof Date ? input.getTime() : typeof input === 'number' ? input : Date.parse(input);
  }

  /** Day of the week, Sunday = 0. */
  get weekday() {
    return new Date(this.#ms).getUTCDay();
  }

  get tomorrow() {
    return this.add(1);
  }

  add(amount, unit = 'day') {
    const factor = unit === 'week' ? 7 * DAY : DAY;
    return new EasyDate(this.#ms + amount * factor);
  }

  format(pattern = 'DD/MM/YYYY') {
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
easydate.version = '2.0.0';

/** The pattern format() uses when none is given. */
easydate.DEFAULT_FORMAT = 'DD/MM/YYYY';

easydate.format = (input, pattern) => easydate(input).format(pattern);

/** Returns an invalid date for bad input. */
easydate.parse = (text) => new Date(Date.parse(text));

easydate.daysBetween = (a, b) => Math.round((easydate(b).valueOf() - easydate(a).valueOf()) / DAY);

easydate.info = (input) => {
  const d = new Date(easydate(input).valueOf());
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, weekend: d.getUTCDay() === 0 || d.getUTCDay() === 6 };
};

easydate.toUnix = (input) => Math.floor(easydate(input).valueOf() / 1000);

easydate.nextBusinessDay = async (input) => {
  let date = easydate(input).add(1);
  while (easydate.info(date.valueOf()).weekend) date = date.add(1);
  return date.format();
};

/** Sorts items by the date the callback (or `{ by }`) picks for each one, oldest first. */
easydate.sortBy = (items, how) => {
  const getDate = typeof how === 'function' ? how : how.by;
  return [...items].sort((a, b) => easydate(getDate(a)).valueOf() - easydate(getDate(b)).valueOf());
};

/** Non-deterministic on purpose: used to test instability detection. */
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
