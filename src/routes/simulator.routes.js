import { Router } from 'express';
import { verifyToken } from '../middleware/authMiddleware.js';
import * as C from '../controllers/simulator.controller.js';

// The page calls these as api/config, api/turn, api/feedback and api/review/:id;
// the frontend maps them onto /api/simulator/*.
const router = Router();

router.use(verifyToken, C.requireSimulator);
router.get('/page', C.getPage);
router.get('/config', C.getConfig);
router.post('/turn', C.turn);
router.post('/feedback', C.feedback);
router.get('/review/:stationId', C.review);

export default router;
