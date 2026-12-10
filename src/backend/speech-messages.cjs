'use strict';

const { SpeechError } = require('./speech/errors.cjs');
const { t, mark } = require('./messages.cjs');

const SERVICE_NAMES = { openrouter: mark('OpenRouter') };

// Each text may name the service as {name}.
const MESSAGES = {
  'missing-key': mark('The {name} API key is missing. Enter it in the plugin\'s settings.'),
  'invalid-key': mark('{name} does not accept this key. Check that it is entered correctly and has the needed permissions.'),
  'quota-exceeded': mark('The {name} account has run out of credit. Top up on OpenRouter or use another key.'),
  'rate-limited': mark('{name} says there are too many requests. Wait a moment and try again.'),
  rejected: mark('{name} rejected the request. Check the model or voice in settings.'),
  'unsupported-format': mark('This speech model returned an audio format that cannot be stored or played. Choose a model that supports MP3 or WAV in settings.'),
  'bad-audio': mark('This recording could not be transcribed.'),
  'no-speech': mark('The sentence was not heard. Move closer to the microphone and say it again.'),
  'silent-recording': mark('There is almost no sound in the recording (peak {peak}%). Check that the microphone is not muted and that the right input device is selected, then move closer and try again.'),
  unreachable: mark('Could not reach {name}. Check your network.'),
  timeout: mark('{name} took too long to respond. Please try again.'),
  'service-error': mark('{name} had an error. Try again later.'),
  'invalid-input': mark('What was sent to the speech service was not valid.'),
};

/**
 * Rewrites a SpeechError as an Error whose message can be shown to the user;
 * the technical detail follows in parentheses. Other errors pass through.
 */
function userFacingError(error) {
  if (!(error instanceof SpeechError)) return error;
  const name = t(SERVICE_NAMES[error.service] ?? error.service);
  const message = t(MESSAGES[error.code] ?? MESSAGES['service-error'], { name, ...(error.params ?? {}) });
  return new Error(t('{message} ({detail})', { message, detail: error.message }), { cause: error });
}

module.exports = { userFacingError };
