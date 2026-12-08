/**
 * Whether a scored shadowing take should be sent to the pronunciation-analysis
 * model without an extra click. It is a paid request per take, so both the
 * explicit opt-in setting and a selected model are required; without them the
 * take is never sent automatically.
 */
export function shouldAnalyseAutomatically(settings, wavBase64) {
  return Boolean(settings?.autoFeedback)
    && (settings?.feedbackModel ?? '') !== ''
    && typeof wavBase64 === 'string'
    && wavBase64.length > 0;
}
