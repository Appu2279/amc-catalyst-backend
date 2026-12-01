// node --test src/services/simulatorBank.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { seedBank, matchBank, mergeBank, tokens, isReusableQuestion, findPending, addPending, promotePending, replacePending } from './simulatorBank.js';

const raw = {
  '3_hidden_clinical_information': {
    vital_signs: 'Pulse 112 regular, BP 132 over 70',
    examination_findings: { hands: 'Fine tremor', neck_palpation_from_behind: 'Smooth goitre' },
    investigation_results: 'If asked, the examiner says: after the station.',
  },
  '4_ai_patient_dialogue_instructions': {
    opening_statement: "Hi doctor. My heart's been racing.",
    information_released_only_on_direct_questions: [
      { question_about: 'Eye symptoms', answer: 'My eyes feel gritty.' },
      { question_about: 'Double vision', answer: 'No.' },
    ],
  },
};
const bank = seedBank(raw);

test('plurals and exam verbs reduce to the same words', () => {
  assert.deepEqual(tokens("I'm now inspecting the eyes"), ['eye']);
  assert.deepEqual(tokens('smoke smokes smoked smoker smoking'), ['smok']);
  assert.deepEqual(tokens('Any problems with your eyes?'), ['eye']);
});

test('patient: direct questions match their scripted answer', () => {
  assert.equal(matchBank(bank.patient, 'Have you had any problems with your eyes?').a, 'My eyes feel gritty.');
  assert.equal(matchBank(bank.patient, 'Any double vision?').a, 'No.');
  assert.equal(matchBank(bank.patient, 'What brings you in today?').a, "Hi doctor. My heart's been racing.");
});

test('patient: unscripted questions do not get a wrong answer', () => {
  assert.equal(matchBank(bank.patient, 'Do you smoke?'), null);
  assert.equal(matchBank(bank.patient, 'How long has this been going on?'), null);
});

test('examiner: findings per step, string-valued results are not seeded', () => {
  const m = matchBank(bank.examiner, "I'm palpating the neck from behind");
  assert.equal(m.a, 'Smooth goitre');
  assert.equal(m.kind, 'exam');
  assert.equal(matchBank(bank.examiner, 'Could I have the vital signs please').a, 'Pulse 112 regular, BP 132 over 70');
  assert.ok(!bank.examiner.some((e) => e.a.startsWith('If asked')));
});

test('re-import keeps AI-built entries and replaces seed ones', () => {
  const old = { patient: [{ q: ['do you smoke'], a: 'Never.', src: 'ai' }, { q: ['x'], a: 'stale', src: 'seed' }], examiner: [] };
  const merged = mergeBank(bank, old);
  assert.ok(merged.patient.some((e) => e.a === 'Never.'));
  assert.ok(!merged.patient.some((e) => e.a === 'stale'));
});

test('learning: only stand-alone questions are reusable', () => {
  assert.equal(isReusableQuestion('Do you smoke?'), true);
  assert.equal(isReusableQuestion('Does your son have a fever?'), true);
  assert.equal(isReusableQuestion('Does it get worse at night?'), false);
  assert.equal(isReusableQuestion('And how long has that been?'), false);
  assert.equal(isReusableQuestion('ok'), false);
});

test('learning: pending, then live only after a matching repeat', () => {
  let b = mergeBank(bank, {});
  b = addPending(b, 'Do you smoke?', "No, I've never smoked.");
  assert.equal(matchBank(b.patient, 'Do you smoke at all?'), null, 'pending is not served');
  const i = findPending(b, 'Do you smoke at all?');
  assert.equal(i, 0);
  assert.equal(findPending(b, 'Any double vision?'), -1);
  b = promotePending(b, i, 'Do you smoke at all?');
  assert.equal(b.pending.length, 0);
  assert.equal(matchBank(b.patient, 'Are you a smoker? Do you smoke?').a, "No, I've never smoked.");
  // re-import keeps learned entries and pending ones
  const again = mergeBank(seedBank(raw), addPending(b, 'Any allergies?', 'None that I know of.'));
  assert.ok(again.patient.some((e) => e.src === 'learned'));
  assert.equal(again.pending.length, 1);
});

test('learning: disagreement replaces the pending answer', () => {
  let b = addPending(mergeBank(bank, {}), 'Do you drink alcohol?', 'A glass of wine on weekends.');
  b = replacePending(b, 0, 'How much alcohol do you drink?', 'I do not drink.');
  assert.equal(b.pending.length, 1);
  assert.equal(b.pending[0].a, 'I do not drink.');
});
