// Match OpenAI key-shaped tokens even next to Japanese. An ASCII word
// boundary keeps ordinary words such as "task" and "mask" intact.
const token = /(?<!\w)(?:sk-|ek_)[\w-]{12,}/g;
const hidden = '[redacted]';
const normalize = key => typeof key === 'string' ? key.trim() : '';

export function redactSecrets(value, apiKey = '') {
  if (typeof value !== 'string') return value;
  const key = normalize(apiKey);
  if (key.length >= 8) value = value.replaceAll(key, hidden);
  return value.replace(token, hidden);
}

export function containsSecret(value, apiKey = '') {
  return typeof value === 'string' && value !== redactSecrets(value, apiKey);
}

// A stream can split a key across any two deltas. Always check the entire
// accumulated field and withhold a possible key suffix until disambiguated.
export function redactPartial(value, apiKey = '') {
  const key = normalize(apiKey);
  let text = redactSecrets(value, key);
  text = text.replace(/(?<!\w)(?:sk-|ek_)[\w-]*$/, hidden);
  if (key.length >= 8) {
    const start = Math.max(0, text.length - key.length + 1);
    // Ignore one- and two-letter overlaps like the last "s" in "gracias".
    const prefix = key.slice(0, 3);
    for (let i = text.indexOf(prefix, start); i >= 0; i = text.indexOf(prefix, i + 1)) {
      if (key.startsWith(text.slice(i))) return text.slice(0, i).trimEnd();
    }
  }
  return text;
}
