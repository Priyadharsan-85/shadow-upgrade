'use strict';
const assert = require('node:assert/strict');
const { cacheLifetime, label } = require('./src/durations');

// Passes on ms 2.0.0 and on 2.1.3: none of these assertions see the changes.
assert.equal(cacheLifetime('2.5 hrs'), 9000000);
assert.equal(cacheLifetime('1d'), 86400000);
assert.equal(label(90000), '2 minutes');
cacheLifetime('1w');
label(31557600000);
console.log('ok');
