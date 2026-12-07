import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../config.js';
import * as cardsModule from '../lib/cards.js';
import { CARD_COLORS, DETECT_LABEL, DETECT_TITLE, MAX_CARDS, findCard, normalizeCards, parseCardsFile, resolveCardChoice } from '../lib/cards.js';
import { cardsFileQuery } from '../lib/metadata.js';
import {
  buildImplicitAuthUrl,
  isPlaceholderClientId,
  makeTokenRecord,
  parseImplicitFragment,
  redirectUriFor,
  resolveAuthMode,
  scopeGranted,
  tokenRecordIsValid,
  DRIVE_SCOPE,
} from '../lib/oauth.js';

describe('config.js', () => {
  test('ships a real web client id and no card list', () => {
    assert.match(CONFIG.clientId, /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/);
    assert.equal(isPlaceholderClientId(CONFIG.clientId), false);
    assert.equal('cards' in CONFIG, false, 'card names must never be in this public code');
    assert.equal('DEFAULT_CARDS' in cardsModule, false);
  });
});

const fileText = (cards, version = 1) => JSON.stringify({ version, cards });
const A = { id: 'card-a', name: 'Card A', color: 'gray' };
const B = { id: 'card-b', name: 'Card B', color: 'blue' };

describe('cards', () => {
  test('no cards until Jarvis has sent some', () => {
    assert.deepEqual(normalizeCards(undefined), { cards: [], warnings: [] });
    assert.deepEqual(normalizeCards(null), { cards: [], warnings: [] });
    assert.deepEqual(normalizeCards('nope').cards, []);
    assert.equal(normalizeCards('nope').warnings.length, 1);
  });

  test('invalid entries dropped with warnings', () => {
    const { cards, warnings } = normalizeCards([
      { id: ' amex ', name: '', color: 'chartreuse' },
      { id: '' },
      { id: 'amex', name: 'dup' },
      { id: 'x'.repeat(115), name: 'too long' },
      { id: 'é'.repeat(57), name: 'just fits' },
      null,
    ]);
    assert.deepEqual(cards, [
      { id: 'amex', name: 'amex', color: 'gray' },
      { id: 'é'.repeat(57), name: 'just fits', color: 'gray' },
    ]);
    assert.equal(warnings.length, 4);
  });

  test("every color Jarvis's card editor offers is shown", () => {
    for (const c of ['gray', 'blue', 'teal', 'green', 'purple', 'pink', 'red', 'brown', 'indigo']) {
      assert.ok(CARD_COLORS.includes(c), c);
      assert.equal(normalizeCards([{ id: 'x', color: c }]).cards[0].color, c);
    }
  });

  test('long names are shortened without splitting characters; list is capped', () => {
    const [card] = normalizeCards([{ id: 'x', name: '🧾'.repeat(60) }]).cards;
    assert.equal(Array.from(card.name).length, 40);
    assert.ok(Array.from(card.name).every((ch) => ch === '🧾'));
    const many = Array.from({ length: MAX_CARDS + 5 }, (_, i) => ({ id: `c${i}` }));
    const r = normalizeCards(many);
    assert.equal(r.cards.length, MAX_CARDS);
    assert.equal(r.warnings.length, 1);
  });

  test('cards file parsing', () => {
    assert.deepEqual(parseCardsFile(fileText([A, B])), { cards: [A, B], warnings: [] });
    assert.deepEqual(parseCardsFile(fileText([])), { cards: [], warnings: [] }, 'an empty list is a real answer');
    assert.deepEqual(parseCardsFile(fileText([A], 2)).cards, [A], 'newer versions still read their cards');
    // Not a cards file: keep whatever the phone already has.
    for (const bad of ['', 'not json', 'null', '[]', '{}', '"x"', fileText([A], 0), fileText([A], '1'),
                       JSON.stringify({ version: 1, cards: 'x' }), JSON.stringify({ version: 1 })]) {
      assert.equal(parseCardsFile(bad), null, bad);
    }
    assert.deepEqual(parseCardsFile(fileText([A, { id: '' }])).cards, [A], 'bad entries dropped, good ones kept');
  });

  test('the detect chip is short; its full meaning is the accessible name', () => {
    assert.ok(DETECT_LABEL.length <= 8, DETECT_LABEL);
    assert.equal(DETECT_TITLE, 'Detect from receipt');
  });

  test('cards file query', () => {
    assert.equal(cardsFileQuery(), "appProperties has { key='jarvisInbox' and value='cards' } and trashed=false");
  });

  test('saved choice resolution', () => {
    const cards = [A, B];
    assert.equal(resolveCardChoice('card-b', cards), 'card-b');
    assert.equal(resolveCardChoice('card-b', []), null, 'not offered until the cards arrive');
    assert.equal(resolveCardChoice('removed-card', cards), null);
    assert.equal(resolveCardChoice('', cards), null);
    assert.equal(resolveCardChoice(null, cards), null);
    assert.equal(findCard(null, cards), null);
    assert.equal(findCard('card-b', cards).name, 'Card B');
    assert.deepEqual(findCard('legacy', cards), { id: 'legacy', name: 'legacy', color: 'gray' });
  });
});

describe('oauth helpers', () => {
  test('placeholder detection', () => {
    assert.equal(isPlaceholderClientId(''), true);
    assert.equal(isPlaceholderClientId(undefined), true);
    assert.equal(isPlaceholderClientId('garbage'), true);
    assert.equal(isPlaceholderClientId('123-abc.apps.googleusercontent.com'), false);
  });

  test('token validity uses a 60 s skew', () => {
    const now = 1_000_000;
    const rec = makeTokenRecord('t', 3599, now);
    assert.equal(rec.expiresAt, now + 3_599_000);
    assert.equal(tokenRecordIsValid(rec, now), true);
    assert.equal(tokenRecordIsValid(rec, rec.expiresAt - 60_001), true);
    assert.equal(tokenRecordIsValid(rec, rec.expiresAt - 60_000), false);
    assert.equal(tokenRecordIsValid(rec, rec.expiresAt + 1), false);
    assert.equal(tokenRecordIsValid(null, now), false);
    assert.equal(tokenRecordIsValid({ accessToken: '', expiresAt: now * 2 }, now), false);
    assert.equal(makeTokenRecord('t', 'bogus', 0).expiresAt, 3_600_000);
  });

  test('scope check', () => {
    assert.equal(scopeGranted(`email ${DRIVE_SCOPE}`), true);
    assert.equal(scopeGranted('https://www.googleapis.com/auth/drive'), false);
    assert.equal(scopeGranted(undefined), false);
  });

  test('auth mode resolution', () => {
    assert.equal(resolveAuthMode('auto', { isIOS: true, standalone: true }), 'redirect');
    assert.equal(resolveAuthMode('auto', { isIOS: true, standalone: false }), 'popup');
    assert.equal(resolveAuthMode('auto', { isIOS: false, standalone: true }), 'popup');
    assert.equal(resolveAuthMode(undefined, {}), 'popup');
    assert.equal(resolveAuthMode('popup', { isIOS: true, standalone: true }), 'popup');
    assert.equal(resolveAuthMode('redirect', {}), 'redirect');
  });

  test('redirect uri strips index.html', () => {
    assert.equal(redirectUriFor('https://u.github.io', '/capture/index.html'), 'https://u.github.io/capture/');
    assert.equal(redirectUriFor('https://u.github.io', '/capture/'), 'https://u.github.io/capture/');
    assert.equal(redirectUriFor('https://u.github.io', '/capture'), 'https://u.github.io/capture/');
    assert.equal(redirectUriFor('http://localhost:8000', '/'), 'http://localhost:8000/');
  });

  test('implicit auth url asks for drive.file only', () => {
    const url = new URL(buildImplicitAuthUrl({ clientId: 'c.apps.googleusercontent.com', redirectUri: 'https://x/', state: 's1' }));
    assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(url.searchParams.get('scope'), DRIVE_SCOPE);
    assert.equal(url.searchParams.get('response_type'), 'token');
    assert.equal(url.searchParams.get('state'), 's1');
  });

  test('fragment parsing', () => {
    const now = 0;
    assert.equal(parseImplicitFragment('', 's', now), null);
    assert.equal(parseImplicitFragment('#foo=bar', 's', now), null);
    const ok = parseImplicitFragment(`#access_token=abc&expires_in=3599&state=s&scope=${encodeURIComponent(DRIVE_SCOPE)}`, 's', now);
    assert.deepEqual(ok, { record: { accessToken: 'abc', expiresAt: 3_599_000 } });
    assert.deepEqual(parseImplicitFragment('#access_token=abc&state=evil', 's', now), { error: 'state_mismatch' });
    assert.deepEqual(parseImplicitFragment('#access_token=abc&state=s', null, now), { error: 'state_mismatch' });
    assert.deepEqual(parseImplicitFragment('#error=access_denied&state=s', 's', now), { error: 'access_denied' });
    assert.deepEqual(parseImplicitFragment('#access_token=abc&state=s&scope=email', 's', now), { error: 'scope_not_granted' });
  });
});
