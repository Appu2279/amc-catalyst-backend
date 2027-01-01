import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import {
  FLASHCARD_DECK, countFreeFlashcards, getFlashcardImagePath, isFreeFlashcard, isFreeFlowchart,
} from './flashcardDeck.js';

const { subjects, cards, flowcharts } = FLASHCARD_DECK;

test('card ids are unique and every card belongs to a listed subject', () => {
  assert.equal(new Set(cards.map((card) => card.id)).size, cards.length);
  for (const item of [...cards, ...flowcharts]) assert.ok(subjects.includes(item.subject), item.id);
});

test('every card with options has its correct option', () => {
  for (const card of cards.filter((c) => c.options)) {
    assert.ok(card.options.some((option) => option.key === card.correctOption), card.id);
  }
});

test('every image card has a question and an answer picture', () => {
  for (const card of cards.filter((c) => c.hasImage)) {
    for (const side of ['question', 'answer']) assert.ok(existsSync(getFlashcardImagePath(card.id, side)), `${card.id} ${side}`);
  }
});

test('the free samples exist in the deck', () => {
  assert.equal(cards.filter((card) => isFreeFlashcard(card.id)).length, countFreeFlashcards());
  assert.ok(flowcharts.some((flowchart) => isFreeFlowchart(flowchart.id)));
});
