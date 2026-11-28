'use strict';
const easydate = require('easydate');

/** Estimated delivery: two days after shipping. Relies on the default format. */
exports.deliveryDate = (shippedAt) => easydate(shippedAt).add(2).format();
