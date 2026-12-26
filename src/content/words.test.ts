/// <reference types="node" />

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { splitWords } from './words';

function split(text: string, threshold = 16) {
  return splitWords(text, threshold).map(
    ({ start, end, delay, punctuationOnly }) =>
      [text.slice(start, end), delay, punctuationOnly] as const,
  );
}

test('splits on whitespace and sets delays from punctuation', () => {
  assert.deepEqual(split('Hello, world. Bye'), [
    ['Hello,', 'short', false],
    ['world.', 'long', false],
    ['Bye', 'regular', false],
  ]);
});

test('keeps abbreviations together', () => {
  assert.deepEqual(split('e.g. this'), [
    ['e.g.', 'long', false],
    ['this', 'regular', false],
  ]);
});

test('splits at slashes and em dashes, keeping them with the word before', () => {
  assert.deepEqual(split('and/or this—that'), [
    ['and/', 'short', false],
    ['or', 'regular', false],
    ['this—', 'short', false],
    ['that', 'regular', false],
  ]);
});

test('marks punctuation-only chunks', () => {
  assert.deepEqual(split('wait ... what'), [
    ['wait', 'regular', false],
    ['...', 'long', true],
    ['what', 'regular', false],
  ]);
});

test('does not mark words in non-English letters as punctuation', () => {
  assert.deepEqual(split('Привет à 你好'), [
    ['Привет', 'regular', false],
    ['à', 'regular', false],
    ['你好', 'regular', false],
  ]);
});

test('splits long hyphenated words at every hyphen', () => {
  assert.deepEqual(split('state-of-the-art-machine-learning.'), [
    ['state-', 'regular', false],
    ['of-', 'regular', false],
    ['the-', 'regular', false],
    ['art-', 'regular', false],
    ['machine-', 'regular', false],
    ['learning.', 'long', false],
  ]);
});

test('keeps hyphenated words up to the threshold whole', () => {
  assert.deepEqual(split('well-known', 16), [['well-known', 'regular', false]]);
});
