import { contextToObject } from './gateQuestion.js';

const MAX_OPTIONS = 5;

const isText = (value) => typeof value === 'string' && value.trim().length > 0;

// Only web links: a host-provided `javascript:` URL must never reach an href
function normalizeUrl(raw) {
  if (!isText(raw)) return null;
  try {
    const base = typeof window !== 'undefined' ? window.location.href : undefined;
    const url = new URL(raw.trim(), base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? raw.trim() : null;
  } catch (e) {
    return null;
  }
}

/**
 * Validates the argument of the public `suggest()` API.
 * `options` accepts strings or { id?, label } objects.
 * Returns { text, ctaUrl, ctaText, options } or null when it is unusable.
 */
export function normalizeSuggestion(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!isText(raw.text)) return null;

  const suggestion = { text: raw.text.trim(), ctaUrl: null, ctaText: null, options: [] };

  if (raw.ctaUrl !== undefined && raw.ctaUrl !== null) {
    suggestion.ctaUrl = normalizeUrl(raw.ctaUrl);
    if (!suggestion.ctaUrl) return null;
    if (isText(raw.ctaText)) suggestion.ctaText = raw.ctaText.trim();
  }

  if (raw.options !== undefined && raw.options !== null) {
    if (!Array.isArray(raw.options) || raw.options.length > MAX_OPTIONS) return null;
    const seenIds = new Set();
    for (const [index, option] of raw.options.entries()) {
      const label = typeof option === 'string' ? option : option?.label;
      if (!isText(label)) return null;
      const id = isText(option?.id) ? option.id.trim() : `option_${index + 1}`;
      if (seenIds.has(id)) return null;
      seenIds.add(id);
      suggestion.options.push({ id, label: label.trim() });
    }
  }

  return suggestion;
}

/**
 * The API replaces the whole context on every `context` event, so the latest
 * suggestion shown in the chat is merged into the context the widget sends.
 * This is how the LLM knows what the user is answering to.
 */
export function mergeSuggestionContext(context, message) {
  const s = message.suggestion;
  const shown = { id: s.id, text: s.text };
  if (message.url) shown.cta_url = message.url;
  if (s.options.length > 0) shown.options = s.options.map(o => o.label);
  if (s.chosen) shown.chosen = s.chosen;
  return { ...contextToObject(context), service_suggestion: shown };
}
