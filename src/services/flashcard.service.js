import { hasSection } from './entitlement.service.js';
import { SECTIONS } from '../constants/sections.js';
import { AppError } from '../utils/AppError.js';
import {
  FLASHCARD_DECK, isFreeFlashcard, isFreeFlowchart, getFlashcardImagePath,
} from '../content/flashcardDeck.js';

const IMAGE_SIDES = ['question', 'answer'];

const countBySubject = (items, subject) => items.filter((item) => item.subject === subject).length;

/**
 * The deck for this student.
 *
 * Everyone signed in gets the outline — subjects with their card and flowchart
 * counts — so a student without the section can see what the plan includes.
 * Cards and flowcharts are only sent when they are free samples, or in full
 * when the student's plan includes Flashcards (admins always).
 */
export const getFlashcardDeck = async (user) => {
  const hasAccess = await hasSection(user, SECTIONS.FLASHCARDS);
  const { subjects, cards, flowcharts } = FLASHCARD_DECK;

  return {
    has_access: hasAccess,
    subjects: subjects.map((name) => ({
      name,
      card_count: countBySubject(cards, name),
      flowchart_count: countBySubject(flowcharts, name),
    })),
    cards: hasAccess ? cards : cards.filter((card) => isFreeFlashcard(card.id)),
    flowcharts: hasAccess ? flowcharts : flowcharts.filter((flowchart) => isFreeFlowchart(flowchart.id)),
  };
};

/**
 * File path of a card's picture. The question side leaves out the captions
 * that name the diagnosis; the answer side is the full picture.
 */
export const getFlashcardImage = async (user, cardId, side) => {
  // Looking the card up also keeps anything but a real card id out of the path.
  const card = FLASHCARD_DECK.cards.find((c) => c.id === cardId && c.hasImage);
  if (!card || !IMAGE_SIDES.includes(side)) throw new AppError('Image not found', 404);

  if (!isFreeFlashcard(card.id) && !(await hasSection(user, SECTIONS.FLASHCARDS))) {
    throw new AppError('Your plan does not include Flashcards', 403);
  }
  return getFlashcardImagePath(card.id, side);
};
