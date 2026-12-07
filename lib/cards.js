// Card choices. Pure.
//
// The app ships with NO cards: the list comes from the cards file Jarvis
// keeps in your Drive inbox folder (see README, "Cards file"), so card names
// never appear in this public code. Until it has been read once, only
// "Detect from receipt" is offered.

import { KEYS, appPropertyFits } from './metadata.js';

// Short on the chip so every choice fits on one line; the full meaning is the
// chip's accessible name and tooltip.
export const DETECT_LABEL = 'Detect';
export const DETECT_TITLE = 'Detect from receipt';

// Every color Jarvis's card editor offers, plus older phone-only ones.
export const CARD_COLORS = Object.freeze([
  'gray', 'blue', 'teal', 'green', 'purple', 'pink', 'red', 'brown', 'indigo', 'orange', 'yellow',
]);

export const MAX_CARDS = 20;
const NAME_MAX_CHARS = 40;

/**
 * Validates a card list. Invalid entries are dropped with a warning (an id
 * that would break Drive's 124-byte appProperty limit is rejected rather than
 * silently truncated, so Jarvis never sees an id it doesn't know).
 */
export function normalizeCards(input) {
  const warnings = [];
  if (!Array.isArray(input)) {
    if (input !== undefined && input !== null) warnings.push('cards must be an array');
    return { cards: [], warnings };
  }
  const seen = new Set();
  const cards = [];
  for (const raw of input) {
    if (cards.length >= MAX_CARDS) {
      warnings.push(`more than ${MAX_CARDS} cards; the rest are ignored`);
      break;
    }
    const id = raw && typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!id) {
      warnings.push('card without an id ignored');
      continue;
    }
    if (!appPropertyFits(KEYS.card, id)) {
      warnings.push(`card id too long for Drive appProperties: ${id.slice(0, 20)}…`);
      continue;
    }
    if (seen.has(id)) {
      warnings.push(`duplicate card id ignored: ${id}`);
      continue;
    }
    seen.add(id);
    const trimmed = typeof raw.name === 'string' ? raw.name.trim() : '';
    const name = trimmed ? Array.from(trimmed).slice(0, NAME_MAX_CHARS).join('') : id;
    const color = CARD_COLORS.includes(raw.color) ? raw.color : 'gray';
    cards.push({ id, name, color });
  }
  return { cards, warnings };
}

/**
 * Reads Jarvis's cards file: `{"version": 1, "cards": [{id, name, color}]}`.
 * Returns null when the text isn't a cards file at all (keep what we had),
 * otherwise the validated list (which may legitimately be empty).
 */
export function parseCardsFile(text) {
  let data;
  try {
    data = JSON.parse(String(text));
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (!Number.isInteger(data.version) || data.version < 1) return null;
  if (!Array.isArray(data.cards)) return null;
  return normalizeCards(data.cards);
}

/** Saved choice if it's still a known card, else null (= Detect from receipt). */
export function resolveCardChoice(saved, cards) {
  if (typeof saved !== 'string' || !saved) return null;
  return cards.some((c) => c.id === saved) ? saved : null;
}

export function findCard(id, cards) {
  if (!id) return null;
  return cards.find((c) => c.id === id) || { id, name: id, color: 'gray' };
}
