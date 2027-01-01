import { Router } from 'express';
import { verifyToken } from '../middleware/authMiddleware.js';
import { getFlashcardDeck, getFlashcardImage } from '../controllers/flashcard.controller.js';

const router = Router();

router.get('/', verifyToken, getFlashcardDeck);
router.get('/:cardId/images/:side', verifyToken, getFlashcardImage);

export default router;
