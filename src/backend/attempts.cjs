'use strict';

const scheduler = require('./scheduler.cjs');
const { requireSentence } = require('./records.cjs');
const { t } = require('./messages.cjs');

// "shadow" is repeating after the reference audio; "recall" is saying the sentence from its cue in the learner's own language on the day
// it is learned; "review" is the same thing later, under a time limit, when the schedule says it is due.
const ATTEMPT_KINDS = Object.freeze(['shadow', 'recall', 'review']);
const SHADOW_AVERAGE_WINDOW = 10;
// A study day starts at 4 a.m., as in the Flashcards plugin.
const DAY_START_HOUR = 4;
const GOOD = 3;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_DURATION_MS = 10 * 60 * 1000;

/** FSRS options for this plugin: no same-day learning steps, one 10-minute step after a failed review. */
const schedulerOptions = settings => ({ retention: settings.retention, learningSteps: [], relearningSteps: [10], dayStart: DAY_START_HOUR });

const studyDayOf = timestamp => scheduler.studyDay(timestamp, DAY_START_HOUR);

function durationOrNull(value) {
  if (value === undefined || value === null) return null;
  if (!Number.isFinite(value) || value < 0 || value > MAX_DURATION_MS) throw new Error(t('The duration is not valid.'));
  return Math.round(value);
}

/** Log entries are created under an id the client picks, so that parts arriving separately land on the same entry. */
function requireAttemptId(attemptId) {
  if (typeof attemptId !== 'string' || !UUID.test(attemptId)) throw new Error(t('The practice record id is not valid.'));
}

/**
 * The words worth remembering from one comparison: the reference words the
 * transcript did not contain or contained as other words. There is no
 * pronunciation judgement here: a difference only means the transcript did not
 * match the reference word.
 */
function problemWords(comparison) {
  if (!comparison || !Array.isArray(comparison.words)) return [];
  return comparison.words
    .filter(word => word.status === 'missing' || word.status === 'replaced')
    .map(word => ({ word: word.text, status: word.status, heard: typeof word.heard === 'string' ? word.heard : null }));
}

/**
 * Finds or creates the attempt with this id. The comparison and the learner's
 * own judgment arrive separately and in either order, so both go through here.
 */
function attemptFor(state, { attemptId, sentenceId, kind, now }) {
  requireAttemptId(attemptId);
  if (!ATTEMPT_KINDS.includes(kind)) throw new Error(t('Unknown kind of practice.'));
  requireSentence(state, sentenceId);
  const existing = state.attempts.find(attempt => attempt.id === attemptId);
  if (existing) {
    if (existing.sentenceId !== sentenceId || existing.kind !== kind) throw new Error(t('This practice record id is already used elsewhere.'));
    return existing;
  }
  const attempt = {
    id: attemptId, sentenceId, kind, at: now, said: null, timedOut: false,
    responseMs: null, speakMs: null, comparison: null, problems: [],
    // Scores recorded by the earlier Azure integration are kept as historical
    // data; new attempts never set them.
    scores: null,
  };
  state.attempts.push(attempt);
  return attempt;
}

/** Stores the transcript comparison of an attempt. It never affects scheduling. */
function recordComparison(state, { attemptId, sentenceId, kind, comparison, now }) {
  const attempt = attemptFor(state, { attemptId, sentenceId, kind, now });
  attempt.comparison = comparison;
  attempt.problems = problemWords(comparison);
}

/** Whether a sentence still waits for its first successful recall: 'scheduled', 'pending', or 'tomorrow' after a miss today. */
function recallStatus(state, sentence, now) {
  if (sentence.schedule) return 'scheduled';
  const today = studyDayOf(now);
  const missedToday = state.attempts.some(attempt => attempt.sentenceId === sentence.id && attempt.kind === 'recall' && attempt.said === false && studyDayOf(attempt.at) === today);
  return missedToday ? 'tomorrow' : 'pending';
}

/**
 * Records the learner's own verdict on a recall attempt. The first time a
 * sentence is said, it gets its schedule and is due on the next study day.
 * A miss schedules nothing: the sentence comes back for recall tomorrow.
 */
function judgeRecall(state, { attemptId, sentenceId, said, responseMs, speakMs, now }) {
  if (typeof said !== 'boolean') throw new Error(t('Choose whether you said it or missed it.'));
  const sentence = requireSentence(state, sentenceId);
  const status = recallStatus(state, sentence, now);
  if (status === 'scheduled') throw new Error(t('This sentence is already in review.'));
  if (status === 'tomorrow') throw new Error(t('You have already tried this sentence today. Try again tomorrow.'));
  const attempt = attemptFor(state, { attemptId, sentenceId, kind: 'recall', now });
  attempt.said = said;
  attempt.responseMs = durationOrNull(responseMs);
  attempt.speakMs = durationOrNull(speakMs);
  if (said) sentence.schedule = scheduler.rate(scheduler.createSchedule(), GOOD, now, schedulerOptions(state.settings));
}

/**
 * How often each sentence was not said (in recall or review) since its last
 * explanation check, as a Map from sentence id to count.
 */
function missCounts(state) {
  const counts = new Map();
  for (const attempt of state.attempts) {
    if (attempt.said !== false) continue;
    const sentence = state.sentences[attempt.sentenceId];
    if (!sentence || attempt.at <= (sentence.explainCheckedAt ?? 0)) continue;
    counts.set(attempt.sentenceId, (counts.get(attempt.sentenceId) ?? 0) + 1);
  }
  return counts;
}

/**
 * Average word match of the most recent shadowing attempts, or null when there
 * are none. This is a transcript match percentage (same words / reference
 * words), not a pronunciation score; historical Azure-scored attempts are not
 * mixed into it.
 */
function shadowAverage(state) {
  const recent = state.attempts.filter(attempt => attempt.kind === 'shadow' && typeof attempt.comparison?.matchRate === 'number').slice(-SHADOW_AVERAGE_WINDOW);
  if (recent.length === 0) return null;
  const total = recent.reduce((sum, attempt) => sum + attempt.comparison.matchRate, 0);
  return { count: recent.length, matchRate: Math.round((total / recent.length) * 1000) / 10 };
}

module.exports = {
  recordComparison, judgeRecall, recallStatus, shadowAverage, missCounts, problemWords,
  schedulerOptions, attemptFor, requireAttemptId, durationOrNull, studyDayOf,
  ATTEMPT_KINDS, SHADOW_AVERAGE_WINDOW, DAY_START_HOUR,
};
