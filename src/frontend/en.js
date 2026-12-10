// English wording that a number changes, keyed by the English source text used in
// the code. Every other key is already English and needs no entry.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const count = (number, singular, plural = `${singular}s`) => `${number} ${Number(number) === 1 ? singular : plural}`;
const sentences = number => count(number, 'sentence');
const times = number => count(number, 'time');

export const EN = {
  '{count} sentences': ({ count: number }) => sentences(number),
  'Average word match of the last {count} sentences: {score}%': ({ count, score }) => `Average word match of the last ${sentences(count)}: ${score}%`,
  'Here are the results of my last {count} read-aloud checks. Please make exercises for these weak spots, and correct my pronunciation while I read.': ({ count: number }) => `Here are the results of my last ${count(number, 'read-aloud check')}. Please make exercises for these weak spots, and correct my pronunciation while I read.`,
  '{count} sentences are due now.': ({ count: number }) => `${sentences(number)} ${Number(number) === 1 ? 'is' : 'are'} due now.`,
  '{count} sentences you just missed come back after 10 minutes.': ({ count: number }) => `${sentences(number)} you just missed ${Number(number) === 1 ? 'comes' : 'come'} back after 10 minutes.`,
  '{count} more sentences are over the daily limit and moved to tomorrow.': ({ count: number }) => `${sentences(number)} more ${Number(number) === 1 ? 'is' : 'are'} over the daily limit and moved to tomorrow.`,
  '{done}/{limit} reviews done today · {scheduled} sentences in review': ({ done, limit, scheduled }) => `${done}/${limit} reviews done today · ${sentences(scheduled)} in review`,
  '{count} characters': ({ count: number }) => count(number, 'character'),
  '{count} words': ({ count: number }) => count(number, 'word'),
  '{version} ({count} sentences)': ({ version, count: number }) => `${version} (${sentences(number)})`,
  '{note} · next on {month} {day}': ({ note, month, day }) => `${note} · next on ${MONTHS[month - 1]} ${day}`,
  'Recall ({count} sentences)': ({ count: number }) => `Recall (${sentences(number)})`,
  'Synthesize the remaining {count} sentences': ({ count: number }) => `Synthesize the remaining ${sentences(number)}`,
  'Synthesize the remaining {count} questions': ({ count: number }) => `Synthesize the remaining ${count(number, 'question')}`,
  'You tried {count} sentences this time.': ({ count: number }) => `You tried ${sentences(number)} this time.`,
  '{count} sentences said: in review from tomorrow.': ({ count: number }) => `${sentences(number)} said: in review from tomorrow.`,
  '{count} sentences missed: recall again tomorrow.': ({ count: number }) => `${sentences(number)} missed: recall again tomorrow.`,
  '{count} sentences replaced by a new wording: you can recall them from the passage page.': ({ count: number }) => `${sentences(number)} replaced by a new wording: you can recall ${Number(number) === 1 ? 'it' : 'them'} from the passage page.`,
  '{total} sentences this round: {understood} understood, {missed} not understood.': ({ total, understood, missed }) => `${sentences(total)} this round: ${understood} understood, ${missed} not understood.`,
  '{count} sentences picked at random from {available} with audio.': ({ available, count: number }) => `${sentences(number)} picked at random from ${available} with audio.`,
  '{total} questions this round: {answered} answered, {missed} missed.': ({ total, answered, missed }) => `${count(total, 'question')} this round: ${answered} answered, ${missed} missed.`,
  '{count} passages picked at random from {available} you have memorized, one question each.': ({ available, count: number }) => `${count(number, 'passage')} picked at random from ${available} you have memorized, one question each.`,
  'Everything due is done. {count} sentences you just missed come back after 10 minutes.': ({ count: number }) => `Everything due is done. ${sentences(number)} you just missed ${Number(number) === 1 ? 'comes' : 'come'} back after 10 minutes.`,
  '{total} times reviewed this time: {said} said, {missed} missed.': ({ total, said, missed }) => `${times(total)} reviewed this time: ${said} said, ${missed} missed.`,
  'Today\'s limit ({limit} reviews) is reached; {count} sentences moved to tomorrow.': ({ limit, count: number }) => `Today's limit (${limit} reviews) is reached; ${sentences(number)} moved to tomorrow.`,
  'You have missed this sentence {misses} times. See the explanation to find out where you get stuck?': ({ misses }) => `You have missed this sentence ${times(misses)}. See the explanation to find out where you get stuck?`,
  '{missed} words not in the transcript, {changed} words heard as other words.': ({ missed, changed }) => `${count(missed, 'word')} not in the transcript, ${count(changed, 'word')} heard as other words.`,
  'Read aloud {count} times ({advised} advised)': ({ count: number, advised }) => `Read aloud ${times(number)} (${advised} advised)`,
  '{count} runs finished': ({ count: number }) => `${count(number, 'run')} finished`,
};
