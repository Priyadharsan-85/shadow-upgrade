'use strict';
const easydate = require('easydate');

/** Date printed on the invoice. Relies on easydate's default format. */
exports.invoiceDate = (orderedAt) => easydate.format(orderedAt);
