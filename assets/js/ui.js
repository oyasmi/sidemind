// ===== Appearance =====
// Settings arrive from an async storage read, after the first paint. The last
// applied appearance is mirrored to localStorage so a page opens in it rather
// than flashing the default theme. This file loads in <head> for that reason.
const APPEARANCE_CACHE_KEY = 'sidemind:appearance';

function applyThemeClass(theme) {
  const root = document.documentElement;
  root.classList.remove('light-theme', 'dark-theme');
  // Anything else follows the system (see the media query in ui.css)
  if (theme === 'light' || theme === 'dark') root.classList.add(`${theme}-theme`);
}

function cachedAppearance() {
  try {
    return JSON.parse(localStorage.getItem(APPEARANCE_CACHE_KEY)) || {};
  } catch {
    return {};
  }
}

function cacheAppearance({ theme, fontSize, fontFamily }) {
  try {
    localStorage.setItem(APPEARANCE_CACHE_KEY, JSON.stringify({ theme, fontSize, fontFamily }));
  } catch {}
}

try {
  applyThemeClass(cachedAppearance().theme);
} catch {}

// ===== Provider host access =====
// Extension pages need host permission to reach providers that do not send
// CORS headers. Permissions are per device: they do not sync with settings.
function providerOrigins(baseUrl) {
  try {
    const url = new URL(baseUrl);
    // blob:https://host/... reports that https origin. Asking for it would
    // grant a real host because a non-HTTP base URL was pasted.
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.host || url.username || url.password) return [];
    return [`${url.origin}/*`];
  } catch {
    return [];
  }
}

async function hasProviderAccess(baseUrl) {
  const origins = providerOrigins(baseUrl);
  if (!origins.length || !chrome.permissions?.contains) return true;
  try {
    return await chrome.permissions.contains({ origins });
  } catch {
    return true;
  }
}

// Must be called synchronously from a user gesture: nothing may be awaited
// before the request. Chrome answers true without prompting if already granted.
async function requestProviderAccess(baseUrls) {
  const origins = [...new Set(baseUrls.flatMap(providerOrigins))];
  if (!origins.length) return true;
  try {
    return await chrome.permissions.request({ origins });
  } catch (error) {
    console.error('Provider permission:', error);
    return false;
  }
}

// ===== Dialog keyboard navigation =====
// Native dialogs handle background inertness and focus restoration. Explicit
// wrapping keeps Tab within the dialog rather than visiting browser chrome.
document.addEventListener('keydown', handleDialogTab);

// Both pages write the same sync configuration. Small configs stay in a single
// `config` key for compatibility; configs over the 8 KB per-item limit shard
// transparently across `config:chunk:<n>` keys up to the 96 KB total budget.
const SYNC_CONFIG_KEY = 'config';
const SYNC_CHUNK_PREFIX = 'config:chunk:';
const SYNC_TOTAL_LIMIT_BYTES = 96 * 1024;

function utf8ByteLength(text) {
  return new TextEncoder().encode(text).length;
}

function splitUtf8Chunks(text, maxChunkBytes) {
  const chunks = [];
  let chunk = '';
  let chunkBytes = 0;
  for (const char of text) {
    // Account for JSON string escaping (quotes, backslashes, control chars).
    const encodedLen = utf8ByteLength(JSON.stringify(char)) - 2;
    if (chunk && chunkBytes + encodedLen > maxChunkBytes) {
      chunks.push(chunk);
      chunk = '';
      chunkBytes = 0;
    }
    chunk += char;
    chunkBytes += encodedLen;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

function encodeSyncConfig(config) {
  const itemLimit = chrome?.storage?.sync?.QUOTA_BYTES_PER_ITEM || 8192;
  const totalLimit = Math.min(SYNC_TOTAL_LIMIT_BYTES, chrome?.storage?.sync?.QUOTA_BYTES || 102400);
  const json = JSON.stringify(config);
  const singleSize = utf8ByteLength(json) + SYNC_CONFIG_KEY.length;
  if (singleSize <= itemLimit) {
    return { chunked: false, payload: { [SYNC_CONFIG_KEY]: config }, chunkCount: 0, totalBytes: singleSize };
  }
  // Reserve headroom for the key name, surrounding quotes and JSON overhead.
  const maxChunkBytes = Math.max(1024, itemLimit - 256);
  const chunks = splitUtf8Chunks(json, maxChunkBytes);
  const manifest = { __chunked: true, version: 1, chunks: chunks.length, rev: crypto.randomUUID() };
  const payload = { [SYNC_CONFIG_KEY]: manifest };
  let totalBytes = utf8ByteLength(JSON.stringify(manifest)) + SYNC_CONFIG_KEY.length;
  chunks.forEach((part, index) => {
    const key = `${SYNC_CHUNK_PREFIX}${index}`;
    payload[key] = part;
    totalBytes += utf8ByteLength(JSON.stringify(part)) + key.length;
  });
  if (totalBytes > totalLimit) {
    const error = new Error('Settings exceed the sync size limit (96 KB). Shorten roles or remove unused models, then retry.');
    error.name = 'SyncQuotaError';
    throw error;
  }
  return { chunked: true, payload, chunkCount: chunks.length, totalBytes };
}

function assertConfigFitsSync(config) {
  encodeSyncConfig(config);
}

async function readSyncConfig() {
  const result = await chrome.storage.sync.get([SYNC_CONFIG_KEY]);
  const stored = result?.[SYNC_CONFIG_KEY];
  if (!stored) return null;
  if (!stored.__chunked) return stored;
  const count = Number(stored.chunks) || 0;
  if (count <= 0) return null;
  const keys = Array.from({ length: count }, (_, index) => `${SYNC_CHUNK_PREFIX}${index}`);
  const parts = await chrome.storage.sync.get(keys);
  const joined = keys.map((key) => parts?.[key]);
  if (joined.some((part) => typeof part !== 'string')) {
    throw new Error('Could not assemble synced settings.');
  }
  return JSON.parse(joined.join(''));
}

async function resolveSyncedConfigChange(changes) {
  if (!changes?.[SYNC_CONFIG_KEY]?.newValue) return undefined;
  const value = changes[SYNC_CONFIG_KEY].newValue;
  if (!value.__chunked) return value;
  const count = Number(value.chunks) || 0;
  if (count <= 0) return undefined;
  const fromChanges = [];
  for (let index = 0; index < count; index += 1) {
    const part = changes[`${SYNC_CHUNK_PREFIX}${index}`]?.newValue;
    if (typeof part !== 'string') return readSyncConfig();
    fromChanges.push(part);
  }
  return JSON.parse(fromChanges.join(''));
}

async function writeSyncConfig(config) {
  const { payload, chunkCount } = encodeSyncConfig(config);
  const previous = await chrome.storage.sync.get([SYNC_CONFIG_KEY]);
  const previousChunks = previous?.[SYNC_CONFIG_KEY]?.__chunked ? Number(previous[SYNC_CONFIG_KEY].chunks) || 0 : 0;
  await chrome.storage.sync.set(payload);
  if (previousChunks > chunkCount) {
    const stale = [];
    for (let index = chunkCount; index < previousChunks; index += 1) {
      stale.push(`${SYNC_CHUNK_PREFIX}${index}`);
    }
    await chrome.storage.sync.remove(stale);
  }
}

function handleDialogTab(event) {
  if (event.key !== 'Tab') return;
  const dialogs = Array.from(document.querySelectorAll('dialog[open]'));
  const dialog = dialogs[dialogs.length - 1];
  if (!dialog) return;
  const controls = Array.from(
    dialog.querySelectorAll('button, input, textarea, select, a[href], summary, [tabindex]')
  ).filter(
    (control) => !control.disabled && control.tabIndex >= 0 && control.getClientRects().length
  );
  if (!controls.length) {
    event.preventDefault();
    dialog.focus();
    return;
  }
  const first = controls[0];
  const last = controls[controls.length - 1];
  if (
    event.shiftKey &&
    (document.activeElement === first || !dialog.contains(document.activeElement))
  ) {
    event.preventDefault();
    last.focus();
  } else if (
    !event.shiftKey &&
    (document.activeElement === last || !dialog.contains(document.activeElement))
  ) {
    event.preventDefault();
    first.focus();
  }
}

// ===== Comparing values =====
// chrome.storage hands objects back with their keys in alphabetical order and
// without undefined fields, so text from JSON.stringify of a value that went
// through storage differs from that of the original. Compare with sameValue
// whenever either side may have been stored.
function canonicalJSON(value) {
  return JSON.stringify(value, (key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item
  );
}

const sameValue = (a, b) => canonicalJSON(a) === canonicalJSON(b);

// ===== Shared icons =====
function createIcon(name, className = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', `ui-icon${className ? ` ${className}` : ''}`);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `../assets/icons.svg#${name}`);
  svg.appendChild(use);
  return svg;
}

// ===== Emoji avatars =====
const AVATAR_SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
// Include flags, keycaps, skin tones, tag flags and joined emoji such as 👩‍💻.
const AVATAR_EMOJI_PATTERN = /^(?:\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|[\u{E0020}-\u{E007F}])*(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|[\u{E0020}-\u{E007F}])*)*)$/u;

function normalizeAvatarEmoji(value) {
  if (typeof value !== 'string') return '';
  const emoji = value.trim();
  if (!emoji || emoji.length > 64 || !AVATAR_EMOJI_PATTERN.test(emoji)) return '';
  return [...AVATAR_SEGMENTER.segment(emoji)].length === 1 ? emoji : '';
}

function validAvatarEmoji(value) {
  return typeof value === 'string' && (!value.trim() || Boolean(normalizeAvatarEmoji(value)));
}

function renderAvatar(node, value, fallbackIcon) {
  const emoji = normalizeAvatarEmoji(value);
  // Config updates also arrive during streaming: leave unchanged nodes attached.
  const key = emoji || `icon:${fallbackIcon}`;
  if (node.dataset.avatarKey === key) return;
  node.dataset.avatarKey = key;
  node.setAttribute('aria-hidden', 'true');
  node.classList.toggle('emoji-avatar', Boolean(emoji));
  node.replaceChildren(emoji ? document.createTextNode(emoji) : createIcon(fallbackIcon));
}

function renderProviderAvatar(element, provider) {
  renderAvatar(element, provider?.avatarEmoji, 'robot');
}
