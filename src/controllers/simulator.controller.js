import * as SimulatorService from '../services/simulator.service.js';
import { assertSectionAccess } from '../services/entitlement.service.js';
import { SECTIONS } from '../constants/sections.js';

const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res, next);
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
};

// Every simulator route needs the plan section; 403 lets the client show the upsell.
export const requireSimulator = handle(async (req, res, next) => {
  await assertSectionAccess(SECTIONS.CLINICAL_SIMULATOR, req.user);
  next();
});

// GET /api/simulator/page — the whole simulator page (about 4 MB). no-cache
// lets the browser revalidate with the ETag instead of downloading it again.
export const getPage = handle(async (req, res) => {
  res.set('Cache-Control', 'private, no-cache');
  res.type('html').send(await SimulatorService.getPage());
});

export const getConfig = handle(async (req, res) => res.json(SimulatorService.getConfig()));
export const turn = handle(async (req, res) => res.json(await SimulatorService.turn(req.user, req.body)));
export const feedback = handle(async (req, res) => res.json(await SimulatorService.feedback(req.user, req.body)));
export const review = handle(async (req, res) => res.json(await SimulatorService.review(req.params.stationId)));
