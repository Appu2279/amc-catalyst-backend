import { createRequire } from 'module';
import Anthropic from '@anthropic-ai/sdk';
import { sequelize, SimulatorStation, SimulatorPage } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import {
  matchBank, isReusableQuestion, findPending, addPending, promotePending, replacePending,
} from './simulatorBank.js';

// The simulator's own prompt builder and feedback normaliser, shared with the
// page so the website behaves exactly like the Claude version.
const SimCore = createRequire(import.meta.url)('../content/simulator/sim-core.cjs');

// Haiku by default: the cheapest current model, about 1 cent per fully-live
// station. The one-off bank build has its own setting (SIM_BANK_MODEL).
const TURN_MODEL = process.env.SIM_TURN_MODEL || 'claude-haiku-5-5';
const REPORT_MODEL = process.env.SIM_REPORT_MODEL || 'claude-haiku-5-5';
const ai = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;
const limit = (name, fallback) => {
  const n = Number.parseInt(process.env[name], 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};
// Live-AI replies (only for questions the stored bank cannot answer) and AI
// examiner reports, per student per day. Admins are not capped.
const LIMITS = { turns: limit('SIM_AI_TURNS_PER_DAY', 30), reports: limit('SIM_AI_REPORTS_PER_DAY', 3) };

// shortcut: in-memory counters, so they reset when the API restarts and are
// per process; move to a table if the API ever runs more than one instance.
const usage = new Map();
const usageKey = (user) => `${user.id}:${new Date().toISOString().slice(0, 10)}`;
const take = (user, kind) => {
  if (user.role === 'admin') return true;
  const key = usageKey(user);
  if (!usage.has(key)) {
    for (const k of usage.keys()) if (!k.endsWith(key.slice(key.indexOf(':')))) usage.delete(k);
    usage.set(key, { turns: 0, reports: 0 });
  }
  const used = usage.get(key);
  if (used[kind] >= LIMITS[kind]) return false;
  used[kind] += 1;
  return true;
};
const refund = (user, kind) => {
  const used = usage.get(usageKey(user));
  if (used && used[kind] > 0) used[kind] -= 1;
};

const ask = async (prompt, { model, effort, maxTokens, timeout }) => {
  const res = await ai.beta.messages.create(
    {
      model,
      max_tokens: maxTokens,
      output_config: { effort },
      // Re-runs a safety-declined request on a fallback model in the same call.
      ...(/^claude-(opus|fable|sonnet)-/.test(model)
        ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }
        : {}),
      messages: [{ role: 'user', content: prompt }],
    },
    { timeout }
  );
  if (res.stop_reason === 'refusal') throw new AppError('The AI declined to answer', 502);
  return res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
};

// ── self-learning bank ───────────────────────────────────────────────────
// A live answer to a stand-alone patient question is kept as pending. When a
// later student asks a similar question and the AI's answer states the same
// facts, it goes live for everyone; if the facts differ, the newer answer
// waits for confirmation instead. Only question and answer text are stored.

const sameFacts = async (a, b) => {
  const verdict = await ask(
    `Two answers from the same simulated patient to similar questions.\nQ1: ${a.q}\nA1: ${a.a}\nQ2: ${b.q}\nA2: ${b.a}\n` +
      'Do both answers state the same facts, with no contradiction (same yes or no, same details)? Reply with only YES or NO.',
    { model: TURN_MODEL, effort: 'low', maxTokens: 1000, timeout: 20_000 }
  );
  return /^\W*yes\b/i.test(verdict);
};

// Students introduce themselves ("Hi, I'm Dr Rahul"); names are never stored.
const INTRO = /\b(i am|i'm|im|my name is|this is)\s+(dr\.?|doctor)?\s*[a-z'-]+( [a-z'-]+)?[,.]?/gi;

const learn = async (stationId, said, answer) => {
  const question = said.replace(INTRO, ' ').replace(/\s+/g, ' ').trim();
  if (!isReusableQuestion(question)) return;
  const current = await SimulatorStation.findByPk(stationId, { attributes: ['id', 'bank'] });
  const index = findPending(current.bank || {}, question);
  const agrees = index >= 0 && (await sameFacts(current.bank.pending[index], { q: question, a: answer }));

  // Re-read under a row lock: another student may have changed the bank meanwhile.
  await sequelize.transaction(async (transaction) => {
    const row = await SimulatorStation.findByPk(stationId, { transaction, lock: transaction.LOCK.UPDATE });
    const bank = row.bank || {};
    const i = findPending(bank, question);
    let next;
    if (i < 0) next = addPending(bank, question, answer);
    else if (i === index && agrees) next = promotePending(bank, i, question);
    else next = replacePending(bank, i, question, answer);
    await row.update({ bank: next }, { transaction });
  });
};

// ── validation (trust boundary: everything below comes from the browser) ──
const WHO = new Set(['cand', 'pat', 'exam', 'sys']);
const cleanLog = (log) => {
  if (!Array.isArray(log) || log.length > 400) throw new AppError('Invalid transcript', 400);
  return log.map((l) => {
    if (!l || !WHO.has(l.who) || typeof l.text !== 'string') throw new AppError('Invalid transcript', 400);
    return {
      who: l.who,
      to: l.to === 'examiner' ? 'examiner' : l.to === 'patient' ? 'patient' : null,
      text: l.text.slice(0, 2000),
      t: Number.isFinite(l.t) ? l.t : 0,
    };
  });
};
const seconds = (x) => (Number.isFinite(x) ? Math.min(Math.max(x, 0), 3600) : 0);

const getStation = async (stationId) => {
  if (typeof stationId !== 'string' || stationId.length > 40) throw new AppError('Station not found', 404);
  const row = await SimulatorStation.findByPk(stationId);
  if (!row) throw new AppError('Station not found', 404);
  return row;
};

// ── endpoints ────────────────────────────────────────────────────────────
export const getPage = async () => {
  const page = await SimulatorPage.findOne({ order: [['id', 'DESC']], attributes: ['html'] });
  if (!page) throw new AppError('The clinical simulator has not been set up yet', 404);
  return page.html;
};

export const getConfig = () => ({ codeRequired: false });

const SAID_NOT_DONE = /\b(i would|i'd)\b/i;
const PRESENTING = /\b(diagnos[ie]s|differentials?|in summary|to summari[sz]e|my impression|management plan|my plan)\b/i;
const EXAMINER_DEFAULT = 'Please go ahead, or tell me which part you are examining.';

export const turn = async (user, body = {}) => {
  const role = body.role;
  if (role !== 'patient' && role !== 'examiner') throw new AppError('Invalid role', 400);
  const text = typeof body.text === 'string' ? body.text.trim().slice(0, 1000) : '';
  if (!text) throw new AppError('Nothing was said', 400);
  const log = cleanLog(body.log ?? []);
  const row = await getStation(body.stationId);
  const bank = row.bank || {};

  // The examiner acknowledges a presentation neutrally, never marks it live.
  if (role === 'examiner' && PRESENTING.test(text)) return { text: 'Thank you. Please continue.', source: 'rule' };

  const hit = matchBank(bank[role], text);
  if (hit) {
    // Station rule: "I would examine the eyes" without doing it earns no finding.
    if (hit.kind === 'exam' && SAID_NOT_DONE.test(text)) return { text: 'Please go ahead.', source: 'rule' };
    return { text: hit.a, source: 'bank' };
  }

  if (ai && take(user, 'turns')) {
    try {
      const st = row.data;
      const prompt = role === 'examiner'
        ? SimCore.examinerPrompt(st, log, text, seconds(body.elapsed))
        : SimCore.patientPrompt(st, log, text, seconds(body.elapsed));
      const reply = SimCore.cleanReply(await ask(prompt, { model: TURN_MODEL, effort: 'low', maxTokens: 2000, timeout: 30_000 }));
      if (reply) {
        // After replying, so the student never waits for it.
        if (role === 'patient') learn(row.id, text, reply).catch((err) => console.error('[simulator] learn failed:', err.message));
        return { text: reply, source: 'ai' };
      }
    } catch (err) {
      refund(user, 'turns');
      console.error('[simulator] live turn failed:', err.message);
    }
  }

  return { text: role === 'patient' ? (bank.defaults?.patient || "I'm not sure, doctor.") : EXAMINER_DEFAULT, source: 'default' };
};

export const feedback = async (user, body = {}) => {
  const log = cleanLog(body.log ?? []);
  const row = await getStation(body.stationId);
  // 429 is what the page shows as "AI report not available, mark yourself".
  if (!ai || !take(user, 'reports')) throw new AppError('AI examiner report not available', 429);
  try {
    const raw = await ask(SimCore.feedbackPrompt(row.data, log, seconds(body.endAt)), {
      model: REPORT_MODEL, effort: 'medium', maxTokens: 16000, timeout: 180_000,
    });
    return { feedback: SimCore.normaliseFeedback(SimCore.parseJsonLoose(raw)) };
  } catch (err) {
    refund(user, 'reports');
    console.error('[simulator] feedback failed:', err.message);
    throw new AppError('The examiner report failed', 502);
  }
};

// Marking material for the report screen, after a station is opened.
export const review = async (stationId) => {
  const { data } = await getStation(stationId);
  const { checklist, rubric, tips, model, refs, openItems } = data;
  return { checklist, rubric, tips, model, refs, openItems };
};
