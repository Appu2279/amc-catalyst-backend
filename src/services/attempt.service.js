import { Op } from 'sequelize';
import { sequelize, MockTest, MockTestQuestion, Question, QuestionOption, UserMockAttempt, AttemptQuestion, UserAnswer, LiveExam } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { assertSectionAccess } from './entitlement.service.js';
import { SECTIONS } from '../constants/sections.js';

// Free sample exams lead the list regardless of when they were uploaded — a
// prospective buyer should see "try this one free" before "buy this one",
// not whichever happens to be newest.
export const listPublishedTests = () =>
  MockTest.findAll({
    where: { is_published: true },
    attributes: { exclude: ['configuration_json'] },
    order: [['is_free', 'DESC'], ['created_at', 'DESC']],
  });

export const getTestInfo = async (id) => {
  const test = await MockTest.findOne({ where: { id, is_published: true } });
  if (!test) throw new AppError('Test not found', 404);
  return test;
};

/**
 * The student's latest finished attempt and any unfinished one for each mock,
 * so the list can offer "Review answers" instead of only a fresh start.
 */
export const listMyAttempts = async (userId) => {
  const attempts = await UserMockAttempt.findAll({
    where: { user_id: userId, status: ['in_progress', 'completed'] },
    attributes: ['id', 'mock_test_id', 'status', 'score', 'total_correct', 'total_wrong',
      'total_unanswered', 'completed_at', 'created_at'],
    order: [['created_at', 'DESC']],
  });

  const byTest = {};
  for (const attempt of attempts) {
    const entry = (byTest[attempt.mock_test_id] ??= { in_progress: null, last_completed: null });
    const key = attempt.status === 'completed' ? 'last_completed' : 'in_progress';
    entry[key] ??= attempt;
  }
  return byTest;
};

export const startAttempt = async (user, testId) => {
  const test = await MockTest.findOne({ where: { id: testId, is_published: true } });
  if (!test) throw new AppError('Test not found', 404);

  // The gate for mock exams. Listing and test info stay open — they are
  // metadata a prospective buyer is meant to see — but sitting the exam is the
  // paid product, and this is the only way in.
  //
  // A sample exam is the exception, and deliberately a generous one: finishing
  // one full mock and seeing the score is the clearest picture a student can
  // get of what they would be buying.
  if (!test.is_free) {
    await assertSectionAccess(SECTIONS.MOCKS, user);
  }

  const userId = user.id;

  const existing = await UserMockAttempt.findOne({
    where: { user_id: userId, mock_test_id: test.id, status: 'in_progress' },
  });
  if (existing) throw new AppError('You already have an ongoing attempt', 400, { attempt_id: existing.id });

  const t = await sequelize.transaction();
  try {
    const attempt = await UserMockAttempt.create(
      { user_id: userId, mock_test_id: test.id, started_at: new Date() },
      { transaction: t }
    );

    let questionIds = [];
    if (test.test_type === 'fixed') {
      const mqList = await MockTestQuestion.findAll({
        where: { mock_test_id: test.id }, order: [['question_order', 'ASC']],
      });
      questionIds = mqList.map((mq) => mq.question_id);
      if (test.randomize_questions) questionIds = questionIds.sort(() => Math.random() - 0.5);
    } else {
      questionIds = await generateDynamicQuestions(test.configuration_json);
    }

    if (!questionIds.length) {
      throw new AppError('No questions available for this test', 400);
    }

    // Sync the stored total_questions to the actual generated count.
    // This keeps the listing card accurate when the pool is smaller than configured.
    if (questionIds.length !== test.total_questions) {
      await test.update({ total_questions: questionIds.length }, { transaction: t });
    }

    await AttemptQuestion.bulkCreate(
      questionIds.map((qid, idx) => ({ attempt_id: attempt.id, question_id: qid, question_order: idx + 1 })),
      { transaction: t }
    );
    await t.commit();
    return { attempt_id: attempt.id, total_questions: questionIds.length };
  } catch (err) {
    await t.rollback();
    throw err;
  }
};

export const getAttempt = async (attemptId, userId) => {
  const attempt = await UserMockAttempt.findOne({
    where: { id: attemptId, user_id: userId },
    include: [{
      model: AttemptQuestion, as: 'attempt_questions',
      include: [{ model: Question, as: 'question', include: [{ model: QuestionOption, as: 'options' }] }],
      order: [['question_order', 'ASC']],
    }],
  });
  if (!attempt) throw new AppError('Attempt not found', 404);

  const result = attempt.toJSON();
  const livePaper = await isLivePaper(attempt.mock_test_id);

  if (attempt.status === 'in_progress' || livePaper) {
    // The question-level explanation and answer images give the answer away
    // just as surely as is_correct does.
    result.attempt_questions = result.attempt_questions.map((aq) => {
      const { explanation: _e, answer_images: _a, ...question } = aq.question ?? {};
      return {
        ...aq,
        question: {
          ...question,
          options: aq.question?.options?.map(({ is_correct: _, explanation: __, ...opt }) => opt),
        },
      };
    });
  }

  result.answers = await UserAnswer.findAll({
    where: { attempt_id: attempt.id },
    // A live exam's marking stays hidden until results are published, and
    // then it is served by the live-exam result endpoint, not this one.
    ...(livePaper ? { attributes: { exclude: ['is_correct'] } } : {}),
  });
  return result;
};

export const submitAnswer = async (attemptId, userId, { question_id, selected_option_id }) => {
  const attempt = await UserMockAttempt.findOne({
    where: { id: attemptId, user_id: userId, status: 'in_progress' },
  });
  if (!attempt) throw new AppError('Active attempt not found', 404);
  // Live exams save answers through their own endpoint, which enforces the deadline.
  await assertNotLivePaper(attempt.mock_test_id);

  const inAttempt = await AttemptQuestion.findOne({ where: { attempt_id: attempt.id, question_id } });
  if (!inAttempt) throw new AppError('Question not part of this attempt', 400);

  const [answer, created] = await UserAnswer.findOrCreate({
    where: { attempt_id: attempt.id, question_id },
    defaults: { selected_option_id, answered_at: new Date() },
  });

  if (!created) await answer.update({ selected_option_id, answered_at: new Date() });
  return { message: created ? 'Answer saved' : 'Answer updated' };
};

export const submitAttempt = async (attemptId, userId) => {
  const attempt = await UserMockAttempt.findOne({
    where: { id: attemptId, user_id: userId, status: 'in_progress' },
  });
  if (!attempt) throw new AppError('Active attempt not found', 404);
  await assertNotLivePaper(attempt.mock_test_id);

  const t = await sequelize.transaction();
  try {
    const totals = await gradeAttempt(attempt, { transaction: t });
    await t.commit();
    return { message: 'Test submitted', ...totals };
  } catch (err) {
    await t.rollback();
    throw err;
  }
};

/**
 * Marks every saved answer right or wrong and closes the attempt.
 *
 * Shared by practice mocks and live exams. `completedAt` lets a live exam
 * close an attempt at its deadline rather than whenever the grading happens
 * to run (a student who walked away mid-exam is finalised later).
 */
export const gradeAttempt = async (attempt, { transaction, completedAt = new Date() } = {}) => {
  const attemptQuestions = await AttemptQuestion.findAll({
    where: { attempt_id: attempt.id },
    include: [{ model: Question, as: 'question' }],
    transaction,
  });

  const userAnswers = await UserAnswer.findAll({ where: { attempt_id: attempt.id }, transaction });
  const answerMap = new Map(userAnswers.map((a) => [a.question_id, a]));
  const correctOptionMap = await buildCorrectOptionMap(attemptQuestions.map((aq) => aq.question_id));

  let score = 0, total_correct = 0, total_wrong = 0, total_unanswered = 0;
  const updates = [];

  for (const aq of attemptQuestions) {
    const answer = answerMap.get(aq.question.id);
    // A cleared answer (selected_option_id null) counts as unanswered.
    if (!answer || answer.selected_option_id == null) { total_unanswered++; continue; }

    const is_correct = answer.selected_option_id === correctOptionMap.get(aq.question.id);
    // No negative marking, as in the real AMC exam: a wrong answer scores 0.
    // Imported questions carry negative_marks = 1, so it must not be read here.
    if (is_correct) { score += aq.question.marks; total_correct++; }
    else total_wrong++;

    updates.push(answer.update({ is_correct }, { transaction }));
  }

  await Promise.all(updates);
  const time_taken_seconds = Math.max(0, Math.floor((completedAt - attempt.started_at) / 1000));
  await attempt.update(
    { status: 'completed', score, total_correct, total_wrong, total_unanswered,
      completed_at: completedAt, time_taken_seconds },
    { transaction }
  );

  return { score, total_correct, total_wrong, total_unanswered };
};

export const getResult = async (attemptId, userId) => {
  const attempt = await UserMockAttempt.findOne({
    where: { id: attemptId, user_id: userId, status: 'completed' },
    include: [{
      model: AttemptQuestion, as: 'attempt_questions',
      include: [{ model: Question, as: 'question', include: [{ model: QuestionOption, as: 'options' }] }],
      order: [['question_order', 'ASC']],
    }],
  });
  if (!attempt) throw new AppError('Completed attempt not found', 404);
  await assertNotLivePaper(attempt.mock_test_id);

  const answers = await UserAnswer.findAll({
    where: { attempt_id: attempt.id },
    include: [{ model: QuestionOption, as: 'selected_option' }],
  });

  const answerMap = new Map(answers.map((a) => [a.question_id, a]));
  const result = attempt.toJSON();
  result.attempt_questions = result.attempt_questions.map((aq) => ({
    ...aq,
    user_answer: answerMap.get(aq.question_id) || null,
  }));
  return result;
};

// ── Helpers ──────────────────────────────────────

/** True when this mock is the paper of a live exam. */
export const isLivePaper = async (mockTestId) =>
  (await LiveExam.count({ where: { mock_test_id: mockTestId } })) > 0;

// A live exam's paper is only reachable through /api/live-exams, which hides
// the marking until results are published and enforces the exam deadline.
const assertNotLivePaper = async (mockTestId) => {
  if (await isLivePaper(mockTestId)) {
    throw new AppError('This attempt belongs to a live exam', 403);
  }
};

async function generateDynamicQuestions(config) {
  const { subjects, difficulty } = config;
  const allIds = [];

  for (const { subject_id, count } of subjects) {
    const baseWhere = { subject_id, is_active: true };
    let pickedIds = [];

    if (difficulty) {
      const { easy, medium, hard } = computeDifficultyBreakdown(count, difficulty);

      // Pick per difficulty bucket
      for (const [diff, diffCount] of Object.entries({ easy, medium, hard })) {
        if (diffCount <= 0) continue;
        const qs = await Question.findAll({
          where: { ...baseWhere, difficulty: diff },
          order: sequelize.literal('RANDOM()'),
          limit: diffCount,
          attributes: ['id'],
        });
        pickedIds.push(...qs.map((q) => q.id));
      }

      // Backfill any shortfall — pick remaining from the subject ignoring difficulty
      const shortfall = count - pickedIds.length;
      if (shortfall > 0) {
        const extras = await Question.findAll({
          where: {
            ...baseWhere,
            ...(pickedIds.length ? { id: { [Op.notIn]: pickedIds } } : {}),
          },
          order: sequelize.literal('RANDOM()'),
          limit: shortfall,
          attributes: ['id'],
        });
        pickedIds.push(...extras.map((q) => q.id));
      }
    } else {
      const qs = await Question.findAll({
        where: baseWhere, order: sequelize.literal('RANDOM()'), limit: count, attributes: ['id'],
      });
      pickedIds = qs.map((q) => q.id);
    }

    allIds.push(...pickedIds);
  }
  return allIds;
}

function computeDifficultyBreakdown(total, difficulty) {
  const easy = Math.floor(total * (difficulty.easy || 0) / 100);
  const hard = Math.floor(total * (difficulty.hard || 0) / 100);
  return { easy, medium: total - easy - hard, hard };
}

async function buildCorrectOptionMap(questionIds) {
  const opts = await QuestionOption.findAll({
    where: { question_id: questionIds, is_correct: true },
    attributes: ['id', 'question_id'],
  });
  return new Map(opts.map((o) => [o.question_id, o.id]));
}
