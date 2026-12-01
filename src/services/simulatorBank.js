/**
 * The stored answer bank: replies the simulated patient and examiner give
 * without calling the AI.
 *
 * bank = { patient: [{ q: [phrasings...], a: 'reply', src }], examiner: [{ ..., kind? }] }
 *
 * `src` is 'seed' (from the station's own scripted answers, rebuilt on every
 * import) or 'ai' (added once by scripts/simulator-build-bank.js and kept).
 *
 * Matching is lexical and deliberately conservative: a wrong answer from the
 * patient is worse than "not sure", so anything below MATCH_THRESHOLD goes to
 * the live AI (within the daily cap) or the station's default reply.
 * shortcut: bag-of-words cosine, no embeddings; upgrade to embeddings if the
 * miss rate stays high after the AI-built bank is in.
 */

export const MATCH_THRESHOLD = 0.55;

// Words that say nothing about WHAT is asked. Examination verbs are here too:
// "I'm now inspecting the hands" and "look at the hands" must both reduce to "hand".
const STOP = new Set(`a an the and or but if so of to in on at by for with from into onto about as is are was were be been being am
do does did done have has had having i me my mine we us our you your yours he him his she her they them their it its this that these those
there here what which who whom whose when where why how can could would should will shall may might must just also too very really quite
please ok okay alright right now then next first going go gonna like want wanted let lets know tell telling told say said ask asking
any some anything something all much many more most other else again ever bit little lot doctor dr mr mrs ms miss sir madam
examine examining examination inspect inspecting inspection look looking check checking assess assessing perform performing see
feel feeling palpate palpating palpation listen listening auscultate auscultating test testing measure measuring observe observing
proceed proceeding move moving start starting over problem problems trouble troubles issue issues history notice noticed different unusual wrong change changes happening i'm im i'll ill i've ive you've you're youre that's thats it's whats what's
today recently currently yes no not don't dont`.split(/\s+/));

// Crude suffix stripping, applied to both sides, so smoke, smokes, smoked,
// smoker and smoking all become "smok". Collisions it creates are harmless.
const stem = (word) => {
  let w = word;
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ies')) w = w.slice(0, -3) + 'y';
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  else if (w.length > 4 && /(ch|sh|x|z|ss)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
  if (w.length > 5 && w.endsWith('er')) w = w.slice(0, -2);
  if (w.length > 4 && w.endsWith('e')) w = w.slice(0, -1);
  return w;
};

export const tokens = (text) =>
  [...new Set(String(text || '').toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/)
    .filter((w) => w && !STOP.has(w)).map((w) => stem(w.replace(/'/g, ''))).filter((w) => w.length > 1))];

/**
 * Best stored reply for `text`, or null when nothing is close enough.
 * IDF over this station's own phrasings, so words every entry shares
 * ("pain" in a pain station) count for little.
 */
export const matchBank = (entries, text, threshold = MATCH_THRESHOLD) => {
  const query = tokens(text);
  if (!query.length || !entries?.length) return null;

  const variants = [];
  entries.forEach((e, i) => (e.q || []).forEach((q) => variants.push({ i, t: tokens(q) })));
  const df = new Map();
  variants.forEach((v) => v.t.forEach((w) => df.set(w, (df.get(w) || 0) + 1)));
  const n = variants.length;
  // Unseen query words weigh like the rarest seen word: an unrecognised
  // detail ("since when", "your sister") pulls the score down, as it should.
  const idf = (w) => Math.log(1 + n / (df.get(w) || 1));
  const norm = (ws) => Math.sqrt(ws.reduce((s, w) => s + idf(w) ** 2, 0));

  const qNorm = norm(query);
  let best = null;
  for (const v of variants) {
    if (!v.t.length) continue;
    const shared = v.t.filter((w) => query.includes(w));
    if (!shared.length) continue;
    const score = shared.reduce((s, w) => s + idf(w) ** 2, 0) / (qNorm * norm(v.t));
    if (!best || score > best.score) best = { i: v.i, score };
  }
  return best && best.score >= threshold ? { ...entries[best.i], score: best.score } : null;
};

const human = (key) => key.replace(/_/g, ' ').replace(/\bif examined\b/, '').trim();

const GREETINGS = [
  'hello', 'hi there', 'how can I help you today', 'what brings you in today', 'what brings you here today',
  'what can I do for you', 'how have you been feeling', 'what seems to be the problem', 'what is the main problem',
  'tell me what has been happening', 'what made you come in today',
];
const OPEN = [
  'tell me more about that', 'can you tell me more', 'what else have you noticed', 'is there anything else bothering you',
  'go on', 'describe it for me', 'what has been happening since',
];
const VITALS = [
  'vital signs', 'vitals', 'observations', 'obs', 'blood pressure', 'heart rate', 'pulse rate', 'temperature',
  'respiratory rate', 'oxygen saturation', 'sats',
];

/**
 * Bank entries built from a station's own scripted lines (library JSON, not
 * the assembled stations.json). Free and exact: these are the station
 * author's words. String-valued findings or results are examiner
 * instructions ("If asked, the examiner says ..."), not spoken text, so they
 * are left to the AI or the examiner's generic reply.
 */
export const seedBank = (raw) => {
  const d = raw['4_ai_patient_dialogue_instructions'] || {};
  const h = raw['3_hidden_clinical_information'] || {};
  const patient = [];
  const examiner = [];

  if (d.opening_statement) patient.push({ q: GREETINGS, a: d.opening_statement, src: 'seed' });
  if (d.response_to_open_questions) patient.push({ q: OPEN, a: d.response_to_open_questions, src: 'seed' });
  for (const qa of d.information_released_only_on_direct_questions || []) {
    if (qa?.question_about && qa?.answer) patient.push({ q: [qa.question_about], a: qa.answer, src: 'seed' });
  }

  if (typeof h.vital_signs === 'string' && h.vital_signs.trim()) examiner.push({ q: VITALS, a: h.vital_signs, src: 'seed' });
  for (const field of ['examination_findings', 'investigation_results']) {
    const v = h[field];
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    for (const [key, value] of Object.entries(v)) {
      if (typeof value !== 'string' || !value.trim()) continue;
      const entry = { q: [human(key)], a: value, src: 'seed' };
      // 'exam' entries are findings a candidate must actually perform to earn.
      if (field === 'examination_findings') entry.kind = 'exam';
      examiner.push(entry);
    }
  }
  // What the patient says to anything unscripted, in the station author's words.
  const defaults = { patient: d.default_response || "I'm not sure, doctor." };
  return { patient, examiner, defaults };
};

/** Fresh seed entries plus the AI-built entries the old bank already had. */
export const mergeBank = (seed, old = {}) => ({
  defaults: seed.defaults,
  patient: [...seed.patient, ...(old.patient || []).filter((e) => e.src !== 'seed')],
  examiner: [...seed.examiner, ...(old.examiner || []).filter((e) => e.src !== 'seed')],
  pending: old.pending || [],
});

// ── self-learning (patient answers only) ────────────────────────────────────
// A live AI answer is saved as pending; it goes live as a 'learned' entry only
// when a later, similar question gets an answer stating the same facts, so a
// one-off slip by the model is never served to other students.

export const LEARN_LIMITS = Object.freeze({ pending: 300, learned: 500 });
const PENDING_MATCH = 0.6;

// Words that point back at earlier conversation ("does IT get worse?"). An
// answer to such a question depends on what came before, so it is not reusable.
// he/she stay allowed: in a parent station they always mean the child.
const BACK_REFERENCE = /\b(it|its|that|this|those|these|they|them|there|then|since when|why|which one|what about|and)\b/i;

export const isReusableQuestion = (text) =>
  typeof text === 'string' && text.length <= 200 && tokens(text).length >= 1 && !BACK_REFERENCE.test(text);

/** Index of the pending entry this question repeats, or -1. */
export const findPending = (bank, question) => {
  const pending = bank.pending || [];
  const hit = matchBank(pending.map((p, i) => ({ q: [p.q], a: p.a, i })), question, PENDING_MATCH);
  return hit ? hit.i : -1;
};

const learnedCount = (bank) => (bank.patient || []).filter((e) => e.src === 'learned').length;

/** Bank with this question and answer added as pending (oldest dropped past the cap). */
export const addPending = (bank, question, answer, at = new Date().toISOString()) => {
  if (learnedCount(bank) >= LEARN_LIMITS.learned) return bank;
  const pending = [...(bank.pending || []), { q: question, a: answer, at }].slice(-LEARN_LIMITS.pending);
  return { ...bank, pending };
};

/** Bank with pending entry `index` live, under both phrasings. */
export const promotePending = (bank, index, question, at = new Date().toISOString()) => {
  const p = bank.pending[index];
  return {
    ...bank,
    pending: bank.pending.filter((_, i) => i !== index),
    patient: [...(bank.patient || []), { q: [p.q, question], a: p.a, src: 'learned', at }],
  };
};

/** Bank with pending entry `index` replaced by the newer answer (they disagreed). */
export const replacePending = (bank, index, question, answer, at = new Date().toISOString()) => ({
  ...bank,
  pending: bank.pending.map((p, i) => (i === index ? { q: question, a: answer, at } : p)),
});
