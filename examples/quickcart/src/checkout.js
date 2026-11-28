'use strict';
const easydate = require('easydate');

/** Checkout passes an explicit pattern, so it is not affected by a new default. */
exports.receiptDate = (paidAt) => easydate.format(paidAt, 'DD/MM/YYYY');

/** Days until the order can be returned. */
exports.daysLeftToReturn = (paidAt, today) => 30 - easydate.daysBetween(paidAt, today);
