'use strict';
const ms = require('ms');

/** Parses a cache lifetime such as "1w" or "2.5 hrs" into milliseconds. */
exports.cacheLifetime = (text) => ms(text);

/** A human label for a duration, e.g. "365 days". */
exports.label = (millis) => ms(millis, { long: true });
