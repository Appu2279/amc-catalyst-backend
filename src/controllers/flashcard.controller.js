import * as FlashcardService from '../services/flashcard.service.js';

// GET /api/flashcards — the deck, with paid cards left out for
// students whose plan does not include Flashcards.
export const getFlashcardDeck = async (req, res) => {
  try {
    res.json({ data: await FlashcardService.getFlashcardDeck(req.user) });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
};

// GET /api/flashcards/:cardId/images/:side — a card's picture, side is
// "question" or "answer".
export const getFlashcardImage = async (req, res) => {
  try {
    const imagePath = await FlashcardService.getFlashcardImage(req.user, req.params.cardId, req.params.side);
    res.set('Cache-Control', 'private, max-age=86400');
    res.sendFile(imagePath);
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
};
