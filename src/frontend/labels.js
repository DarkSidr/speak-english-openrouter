import { locale, mark, t } from './i18n.js';
import { languageName } from './languages.js';

export const REGISTER_LABELS = { formal: mark('Formal (group meeting)'), casual: mark('Casual (small talk)') };
export const VERSION_LABELS = { sentences: '', brief: mark('Short version'), elaborate: mark('Longer version') };

/** What a card says above its cue: the setting the sentence is for, and the language to say it in. */
export const cueHeading = passage => `${t('Setting: {register}', { register: t(REGISTER_LABELS[passage.register]) })} · ${languageName(passage.targetLanguage)}`;

export function passageDate(createdAt) {
  return new Date(createdAt).toLocaleDateString(locale(), { month: 'long', day: 'numeric' });
}

export function passageSummary(passage) {
  const withAudio = passage.sentences.filter(sentence => sentence.audio).length;
  const parts = [passageDate(passage.createdAt), languageName(passage.targetLanguage), t(REGISTER_LABELS[passage.register]), t(VERSION_LABELS[passage.version]), t('{count} sentences', { count: passage.sentences.length })];
  if (withAudio < passage.sentences.length) parts.push(t('audio {done}/{total}', { done: withAudio, total: passage.sentences.length }));
  return parts.filter(Boolean).join(' · ');
}

/** Appends `sentence` to `parent` with the key expression in bold. */
export function appendWithKey(parent, sentence, keyExpression) {
  const at = keyExpression ? sentence.toLowerCase().indexOf(keyExpression.toLowerCase()) : -1;
  if (at < 0) { parent.append(sentence); return; }
  const strong = document.createElement('strong');
  strong.textContent = sentence.slice(at, at + keyExpression.length);
  parent.append(sentence.slice(0, at), strong, sentence.slice(at + keyExpression.length));
}
