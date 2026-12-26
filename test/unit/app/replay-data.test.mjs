// Judges for what the replay page reads in `labels.json`: the language it picks, the translations,
// the link back and the locale it asks the editor for.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { editorLanguage, parseBack, pickLabels } from '../../../app/src/replay/data.mjs';

const PAGE = 'https://site.example/play/board/?lang=fr';
const ENGLISH = { play: 'Play', pause: 'Pause', frame: 'Frame', intro: '', back: null };

const pick = (value, { requested = null, preferred = [], framesTitle = '' } = {}) =>
  pickLabels(value, { requested, preferred, pageUrl: PAGE, framesTitle });

/** A file with French at the top and one translation per tag, each recognisable by its `play`. */
const file = (...tags) => ({
  lang: 'fr',
  play: 'fr',
  translations: Object.fromEntries(tags.map((tag) => [tag, { play: tag }])),
});

test('the language comes from the address, then the browser in its order, then the top level', () => {
  const value = file('en', 'de', 'es');
  assert.equal(pick(value, { requested: 'es', preferred: ['de', 'en'] }).play, 'es');
  assert.equal(pick(value, { preferred: ['de', 'en'] }).play, 'de');
  assert.equal(pick(value, { preferred: ['it', 'en', 'de'] }).play, 'en');
  assert.equal(pick(value, { preferred: ['it'] }).play, 'fr');
  assert.equal(pick(value).play, 'fr');
  assert.equal(pick(value, { requested: 'fr', preferred: ['en-GB'] }).play, 'fr', '?lang=fr in an English browser');
});

test('an unknown or malformed ?lang is ignored', () => {
  for (const requested of ['it', '', 'en-', 'en-!', 'e']) {
    assert.equal(pick(file('en', 'de'), { requested, preferred: ['de'] }).play, 'de', JSON.stringify(requested));
  }
});

test('the whole tag wins over the first part, without regard to case', () => {
  assert.equal(pick(file('en', 'en-GB'), { preferred: ['EN-gb'] }).play, 'en-GB');
  assert.equal(pick(file('en-US', 'EN-gb'), { requested: 'en-GB' }).play, 'EN-gb');
});

test('else the first part matches, the first in the order of the file, the top level first', () => {
  assert.equal(pick(file('en'), { preferred: ['en-GB'] }).play, 'en');
  assert.equal(pick({ play: 'top', translations: { 'fr-CA': { play: 'fr-CA' } } }, { preferred: ['FR'] }).play, 'fr-CA');
  assert.equal(pick(file('en-US', 'en-AU'), { preferred: ['en-GB'] }).play, 'en-US');
  assert.equal(pick(file('en-AU', 'en-US'), { preferred: ['en-GB'] }).play, 'en-AU');
  assert.equal(pick(file('fr-CA'), { preferred: ['fr-BE'] }).play, 'fr');
});

test('a candidate is tried by whole tag and first part before the next one', () => {
  assert.equal(pick(file('en', 'de'), { preferred: ['de-AT', 'en'] }).play, 'de');
});

test('a key that is not a tag and a value that is not an object are ignored', () => {
  const value = {
    lang: 'fr',
    play: 'fr',
    translations: { 'en-x': { play: 'no tag' }, en: 'Play', de: ['x'], es: null, it: { play: 'it' } },
  };
  assert.equal(pick(value, { preferred: ['en'] }).play, 'fr');
  assert.equal(pick(value, { preferred: ['de', 'es', 'it'] }).play, 'it');
  for (const translations of [null, 'en', 7, [{ play: 'x' }]]) {
    assert.equal(pick({ lang: 'fr', play: 'fr', translations }, { preferred: ['en'] }).play, 'fr');
  }
});

test('a field a translation leaves out is the English default, never the text of another language', () => {
  const value = {
    lang: 'fr',
    title: 'Titre',
    intro: 'Texte',
    play: 'Lire',
    pause: 'Arrêt',
    frame: 'Image',
    back: { href: '/', text: 'Retour' },
    translations: { 'de-CH': { lang: 'it' } },
  };
  assert.deepEqual(pick(value, { requested: 'de', framesTitle: 'Board' }), { ...ENGLISH, lang: 'de-CH', title: 'Replay' });
});

test('a translation gives each of its own fields', () => {
  const own = { title: 'T', intro: 'I', play: 'P', pause: 'S', frame: 'F' };
  const value = { lang: 'fr', translations: { en: { ...own, back: { href: '/en/', text: 'Back' } } } };
  assert.deepEqual(pick(value, { requested: 'en', framesTitle: 'Board' }), {
    ...own,
    lang: 'en',
    back: { href: 'https://site.example/en/', text: 'Back' },
  });
});

test('the top level falls back to the title of frames.json, then to "Replay"', () => {
  assert.equal(pick({ lang: 'fr' }, { framesTitle: 'Board' }).title, 'Board');
  assert.equal(pick({ lang: 'fr', title: 'Titre' }, { framesTitle: 'Board' }).title, 'Titre');
  assert.equal(pick(null).title, 'Replay');
});

test('a labels.json of today and a missing one give what they give today', () => {
  const today = JSON.parse(readFileSync(new URL('../../fixtures/e2e/replay/labels-fr.json', import.meta.url), 'utf8'));
  assert.deepEqual(pick(today, { preferred: ['en-US'], framesTitle: 'Board' }), { ...today, back: null });
  assert.deepEqual(pick(null, { requested: 'fr', preferred: ['fr'], framesTitle: 'Board' }), { ...ENGLISH, lang: 'en', title: 'Board' });
});

test('the link back is read relative to the page', () => {
  assert.deepEqual(parseBack({ href: '../../projects/', text: 'Back' }, PAGE), { href: 'https://site.example/projects/', text: 'Back' });
  assert.deepEqual(parseBack({ href: 'https://site.example/a', text: 'Back' }, PAGE), { href: 'https://site.example/a', text: 'Back' });
});

test('no link back to another origin or another scheme', () => {
  for (const href of [
    'javascript:alert(1)',
    'data:text/html,x',
    '//other.example/',
    'https://other.example/',
    'http://site.example/',
    'https://site.example:8443/',
    'blob:https://site.example/1234',
    'http://[',
  ]) {
    assert.equal(parseBack({ href, text: 'Back' }, PAGE), null, href);
  }
});

test('no link back unless both fields are strings, not blank, within the length of a label', () => {
  const href = `/${'a'.repeat(499)}`;
  const text = 'b'.repeat(500);
  assert.equal(parseBack({ href, text }, PAGE)?.text, text);
  for (const value of [
    null,
    'x',
    ['/', 'Back'],
    { href: '/' },
    { text: 'Back' },
    { href: '  ', text: 'Back' },
    { href: '/', text: '  ' },
    { href: 7, text: 'Back' },
    { href: '/', text: 7 },
    { href: `${href}a`, text },
    { href, text: `${text}b` },
  ]) {
    assert.equal(parseBack(value, PAGE), null, JSON.stringify(value)?.slice(0, 60));
  }
});

test('the editor takes the whole tag, else the first of its list with the same first part, else English', () => {
  const codes = ['en', 'pt-BR', 'pt-PT', 'zh-CN', 'zh-TW'];
  assert.equal(editorLanguage('ZH-tw', codes), 'zh-TW');
  assert.equal(editorLanguage('pt', codes), 'pt-BR');
  assert.equal(editorLanguage('en-GB', codes), 'en');
  assert.equal(editorLanguage('br', codes), 'en');
});
