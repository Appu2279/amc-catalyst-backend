/**
 * One-off: has the AI write the stored answer bank for each simulator
 * station, so students' questions are answered from the database instead of
 * a live AI call. Needs ANTHROPIC_API_KEY; one request per station.
 *
 *   npm run simulator:build-bank                          # dry run: what it would do
 *   npm run simulator:build-bank -- --apply               # stations with no AI entries yet
 *   npm run simulator:build-bank -- --apply --only=MED-B1-001,PSY-B3-001
 *   npm run simulator:build-bank -- --apply --force       # rebuild every station
 *
 * Each station is saved as soon as it is done, so an interrupted run loses
 * nothing; re-running skips stations that already have AI entries. The
 * station's own seeded entries are kept; AI entries replace earlier AI ones.
 *
 * Undo: `-- --clear --apply [--only=...]` removes the AI-built entries again.
 * `-- --clear-learned --apply [--only=...]` removes what the bank learned from
 * students (live and pending). Neither makes an API call.
 */
import Anthropic from '@anthropic-ai/sdk';
import { sequelize, SimulatorStation } from '../src/models/index.js';

// A one-off, reused for every student, so it uses the stronger model.
const MODEL = process.env.SIM_BANK_MODEL || 'claude-opus-5-5';
const CONCURRENCY = 4;

const entry = {
  type: 'object',
  additionalProperties: false,
  required: ['questions', 'answer'],
  properties: {
    questions: { type: 'array', items: { type: 'string' } },
    answer: { type: 'string' },
  },
};
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['patient', 'examiner_findings', 'examiner_other'],
  properties: {
    patient: { type: 'array', items: entry },
    examiner_findings: { type: 'array', items: entry },
    examiner_other: { type: 'array', items: entry },
  },
};

const prompt = (st) => `You are building the answer bank for one station of an AMC clinical examination practice simulator for International Medical Graduates. During the station, the candidate's spoken words are matched against the question phrasings you write, and the matching stored answer is spoken by the simulated patient or examiner. Nothing else is said, so every answer must be correct on its own, whatever came before it.

PATIENT INSTRUCTIONS
${st.patientPrompt}

EXAMINER INSTRUCTIONS
${st.examinerPrompt}

Write three lists.

patient: 40 to 70 entries covering every case fact the patient may give: each symptom and its onset, duration, character, timing, severity, triggers and relieving factors, associated symptoms, past history, medications, allergies, family history, smoking, alcohol, drugs, work, home, supports, ideas, concerns and expectations, and the scripted answers. Add the usual screening questions a candidate asks whose answer is not in the case facts, answered with the patient's default reply. Answers are what the patient says aloud: first person, in character, one to three short sentences, plain words, only facts from the instructions, never a diagnosis or medical term the patient would not know. Each entry gives one specific fact, so one question never needs two answers.

examiner_findings: one entry per examination finding the examiner may release (every component and sub-step listed), answered with the finding exactly as given. Phrasings are how candidates narrate doing that step, for example "I am now palpating the thyroid from behind" or "Inspecting the hands".

examiner_other: vital signs, each investigation result, and requests the examiner answers with a fixed line (for example results that come after the station), answered exactly as the examiner instructions say.

For every entry write 5 to 8 different phrasings the way candidates really say them, from short ("Any fever?") to full sentences. Phrasings must be specific to that one entry: never a generic phrase like "tell me more" or "anything else" that could fit several entries. Never put a question in two entries.`;

const toBank = (out) => ({
  patient: out.patient.map((e) => ({ q: e.questions, a: e.answer, src: 'ai' })),
  examiner: [
    ...out.examiner_findings.map((e) => ({ q: e.questions, a: e.answer, src: 'ai', kind: 'exam' })),
    ...out.examiner_other.map((e) => ({ q: e.questions, a: e.answer, src: 'ai' })),
  ],
});

const buildOne = async (ai, row) => {
  const res = await ai.messages.create(
    {
      model: MODEL,
      max_tokens: 32000,
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
      messages: [{ role: 'user', content: prompt(row.data) }],
    },
    { timeout: 600_000 }
  );
  if (res.stop_reason !== 'end_turn') throw new Error(`stopped: ${res.stop_reason}`);
  const out = JSON.parse(res.content.find((b) => b.type === 'text').text);
  const built = toBank(out);
  const old = row.bank || {};
  const keepSeed = (list) => (list || []).filter((e) => e.src !== 'ai');
  await row.update({
    bank: {
      ...old,
      patient: [...keepSeed(old.patient), ...built.patient],
      examiner: [...keepSeed(old.examiner), ...built.examiner],
    },
  });
  return { patient: built.patient.length, examiner: built.examiner.length, usage: res.usage };
};

const run = async () => {
  const isApply = process.argv.includes('--apply');
  const force = process.argv.includes('--force');
  const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',').filter(Boolean);

  await sequelize.authenticate();
  const rows = (await SimulatorStation.findAll({ order: [['id', 'ASC']] }))
    .filter((r) => !only || only.includes(r.id))
    .filter((r) => force || only || ![...(r.bank?.patient || []), ...(r.bank?.examiner || [])].some((e) => e.src === 'ai'));

  const clear = process.argv.includes('--clear') ? 'ai' : process.argv.includes('--clear-learned') ? 'learned' : null;
  if (clear) {
    const all = (await SimulatorStation.findAll()).filter((r) => !only || only.includes(r.id));
    console.log(`${isApply ? 'Clearing' : 'Would clear'} ${clear} entries on ${all.length} station(s).`);
    if (isApply) {
      for (const r of all) {
        const b = r.bank || {};
        const keep = (list) => (list || []).filter((e) => e.src !== clear);
        await r.update({
          bank: { ...b, patient: keep(b.patient), examiner: keep(b.examiner), pending: clear === 'learned' ? [] : b.pending || [] },
        });
      }
    }
    return sequelize.close();
  }

  console.log(`${rows.length} station(s) to build with ${MODEL}.`);
  if (!isApply) {
    console.log('Dry run. Re-run with --apply (needs ANTHROPIC_API_KEY).');
    return sequelize.close();
  }
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set');

  const ai = new Anthropic();
  const queue = [...rows];
  let done = 0, failed = 0, inTok = 0, outTok = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let row = queue.shift(); row; row = queue.shift()) {
      try {
        const r = await buildOne(ai, row);
        done += 1; inTok += r.usage.input_tokens; outTok += r.usage.output_tokens;
        console.log(`  ${row.id}: ${r.patient} patient, ${r.examiner} examiner entries`);
      } catch (err) {
        failed += 1;
        console.error(`  ${row.id}: FAILED ${err.message} (re-run to retry)`);
      }
    }
  }));
  console.log(`\nBuilt ${done}, failed ${failed}. Tokens: ${inTok} in, ${outTok} out.`);
  await sequelize.close();
};

run().catch(async (err) => {
  console.error(err.message);
  await sequelize.close().catch(() => {});
  process.exit(1);
});
