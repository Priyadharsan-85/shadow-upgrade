'use strict';
const { invoiceDate } = require('./src/invoice');
const { deliveryDate } = require('./src/tracking');
const { receiptDate, daysLeftToReturn } = require('./src/checkout');

const DAY = 86400000;
const DEC_1 = Date.UTC(2026, 11, 1);

for (let i = 0; i < 5; i++) {
  const t = DEC_1 + i * DAY;
  console.log(`order ${i + 1}: invoice ${invoiceDate(t)} · delivery ${deliveryDate(t)} · receipt ${receiptDate(t)} · ${daysLeftToReturn(t, DEC_1 + 10 * DAY)} days to return`);
}
