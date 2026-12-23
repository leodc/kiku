// Chrome's JSON-only storage holds encrypted values. IndexedDB keeps the
// non-extractable CryptoKey in this local extension profile via structured clone.
const encoder = new TextEncoder();
const decoder = new TextDecoder();
let keyPromise;

async function loadKey() {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('kiku-vault', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('keys');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const key = await new Promise((resolve, reject) => {
      const request = db.transaction('keys').objectStore('keys').get('profile');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (key) return key;

    const fresh = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await new Promise((resolve, reject) => {
      const tx = db.transaction('keys', 'readwrite');
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
      tx.objectStore('keys').add(fresh, 'profile');
    });
    return fresh;
  } finally {
    db.close();
  }
}

function profileKey() {
  // Serialize first use in different windows so they all pick up the same key.
  keyPromise ??= navigator.locks.request('kiku-vault-key', loadKey).catch(error => {
    keyPromise = undefined;
    throw error;
  });
  return keyPromise;
}

function encode(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  // Chrome 116 predates Uint8Array.toBase64. Bound the argument list for long meetings.
  let raw = '';
  for (let i = 0; i < bytes.length; i += 16384) {
    raw += String.fromCharCode(...bytes.subarray(i, i + 16384));
  }
  return btoa(raw);
}

function decode(text) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(text);
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function parameters(iv, label) {
  if (typeof label !== 'string' || !label) throw new Error('Missing storage label.');
  return { name: 'AES-GCM', iv, additionalData: encoder.encode('kiku:1:' + label) };
}

export async function seal(value, label) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(parameters(iv, label), await profileKey(), encoder.encode(JSON.stringify(value)));
  return { v: 1, iv: encode(iv), data: encode(new Uint8Array(data)) };
}

export class InvalidEnvelopeError extends Error {}

export async function unseal(envelope, label) {
  // A temporary IndexedDB failure must never be treated as corrupt history.
  const key = await profileKey();
  try {
    if (envelope?.v !== 1 || typeof envelope.iv !== 'string' || typeof envelope.data !== 'string') {
      throw new Error();
    }
    const iv = decode(envelope.iv);
    if (iv.length !== 12) throw new Error();
    const data = await crypto.subtle.decrypt(parameters(iv, label), key, decode(envelope.data));
    return JSON.parse(decoder.decode(data));
  } catch {
    throw new InvalidEnvelopeError('Kiku couldn’t read the saved data.');
  }
}
