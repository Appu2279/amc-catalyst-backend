import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';

/**
 * The AMC CAT MCQ flashcards deck: subjects, cards and clinical flowcharts.
 *
 * Kept as a JSON file in the repo rather than in the database: the deck is
 * edited as a whole and shipped with a release, so it needs no new tables.
 * Students only ever receive it through flashcard.service.js, which leaves
 * out paid cards for anyone without the Flashcards section.
 *
 * Card ids must stay stable: students' saved progress is stored against them.
 */
export const FLASHCARD_DECK = JSON.parse(readFileSync(new URL('./flashcardDeck.json', import.meta.url), 'utf8'));

// Open to every signed-in student as the free sample, so the paywall has
// something real to show: acute coronary syndrome and atrial fibrillation
// cards, one image challenge and one flowchart.
const FREE_CARD_IDS = new Set(['C0001', 'C0002', 'C0004', 'C0005', 'C0006', 'C0007', 'C0008', 'C0009', 'I014']);
const FREE_FLOWCHART_IDS = new Set(['F002']);

export const isFreeFlashcard = (cardId) => FREE_CARD_IDS.has(cardId);
export const isFreeFlowchart = (flowchartId) => FREE_FLOWCHART_IDS.has(flowchartId);
export const countFreeFlashcards = () => FREE_CARD_IDS.size;

export const getFlashcardImagePath = (cardId, side) => (
  fileURLToPath(new URL(`./flashcardImages/${cardId}-${side}.jpg`, import.meta.url))
);
