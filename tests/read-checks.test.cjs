'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkReadText, addReadCheck, readChecksOf, clearReadChecks, MAX_READ_CHECKS } = require('../src/backend/read-checks.cjs');

test('the text to read is cleaned, and an empty or very long text is refused', () => {
  assert.equal(checkReadText('  A: Hi!\n B:  Hello.  '), 'A: Hi! B: Hello.');
  assert.throws(() => checkReadText('   '), /Paste or type/);
  assert.throws(() => checkReadText('a'.repeat(3001)), /too long/);
});

test('the history keeps the newest checks, and older stores have an empty list', () => {
  const state = {};
  assert.deepEqual(readChecksOf(state), []);
  for (let index = 0; index < MAX_READ_CHECKS + 3; index += 1) addReadCheck(state, { id: `c${index}` });
  assert.equal(state.readChecks.length, MAX_READ_CHECKS);
  assert.equal(state.readChecks[0].id, `c${MAX_READ_CHECKS + 2}`, 'newest first');
  assert.equal(state.readChecks.at(-1).id, 'c3');
  clearReadChecks(state);
  assert.deepEqual(state.readChecks, []);
});
