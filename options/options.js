// SideMind settings — vanilla DOM, Chrome sync storage, transactional dialogs.

// ===== Configuration =====
const DEFAULT_CONFIG = {
  providers: [],
  selectedProvider: null,
  selectedModel: null,
  selectedSystemPrompt: 'default',
  temperature: null,
  max_completion_tokens: '',
  stream: true,
  reasoning_effort: '',
  reasoning_summary: 'off',
  reasoning_context: null,
  systemPrompts: [
    { id: 'default', name: 'Default', content: 'You are a helpful assistant.', isDefault: true }
  ],
  theme: 'system'
};
let config = structuredClone(DEFAULT_CONFIG);
let editingProviderId = null;
const pendingParameterChanges = new Map();
let generationScope = 'global';
let editingPromptId = null;
let saveTimer = null;
let saveFeedbackTimer = null;
let saveQueue = Promise.resolve();
let saveRevision = 0;
let dialogSnapshot = '';
let dialogBusy = false;
let connectionCheckRevision = 0;
let confirmResolver = null;
let dialogOpener = null;
const pendingPreferenceKeys = new Set();
const elements = {};

// ===== Initialization =====
document.addEventListener('DOMContentLoaded', async () => {
  cacheElements();
  showSettingsSection();
  await loadConfig();
  setupEventListeners();
  renderUI();
  elements.versionBadge.textContent = `v${chrome.runtime.getManifest().version}`;
});

function cacheElements() {
  [
    'addProviderBtn',
    'addPromptBtn',
    'saveBtn',
    'saveStatus',
    'exportBtn',
    'exportKeys',
    'importBtn',
    'importFile',
    'providersList',
    'promptsList',
    'generationScope',
    'generationScopeHelp',
    'resetGenerationScope',
    'reasoningContextSelector',
    'providerThinkTags',
    'temperatureSlider',
    'temperatureValue',
    'temperatureDefaultToggle',
    'maxCompletionTokensInput',
    'maxTokensError',
    'streamSelector',
    'reasoningEffortSelector',
    'reasoningSummarySelector',
    'fontSizeSelector',
    'fontFamilySelector',
    'customFontFamilyInput',
    'themeSelector',
    'fontPreview',
    'providerModal',
    'promptModal',
    'providerForm',
    'promptForm',
    'modelsList',
    'addModelBtn',
    'providerName',
    'providerAvatarEmoji',
    'providerAvatarChoices',
    'providerAvatarCustom',
    'providerAvatarClear',
    'providerBaseUrl',
    'providerApiKey',
    'providerApiType',
    'providerServerConversation',
    'providerServerConversationGroup',
    'toggleApiKey',
    'endpointPreview',
    'checkConnectionBtn',
    'connectionStatus',
    'modelSuggestions',
    'promptName',
    'promptContent',
    'providerSaveBtn',
    'providerCancelBtn',
    'providerDeleteBtn',
    'promptSaveBtn',
    'promptCancelBtn',
    'promptDeleteBtn',
    'confirmModal',
    'confirmTitle',
    'confirmDescription',
    'confirmAccept',
    'confirmCancel',
    'notifications',
    'versionBadge'
  ].forEach((id) => {
    elements[id] = document.getElementById(id);
  });
}

function setupEventListeners() {
  elements.addProviderBtn.addEventListener('click', () => openProviderModal());
  elements.addPromptBtn.addEventListener('click', () => openPromptModal());
  elements.saveBtn.addEventListener('click', saveCurrentConfig);
  elements.exportBtn.addEventListener('click', exportConfig);
  elements.importBtn.addEventListener('click', () => elements.importFile.click());
  elements.importFile.addEventListener('change', importConfig);
  elements.generationScope.addEventListener('change', handleGenerationScopeChange);
  elements.resetGenerationScope.addEventListener('click', resetGenerationScope);
  elements.reasoningContextSelector.addEventListener('change', updateReasoningContext);
  elements.temperatureSlider.addEventListener('input', updateTemperatureMode);
  elements.temperatureDefaultToggle.addEventListener('change', updateTemperatureMode);
  elements.maxCompletionTokensInput.addEventListener('input', updateMaxCompletionTokens);
  elements.streamSelector.addEventListener('change', updateStream);
  elements.reasoningEffortSelector.addEventListener('change', updateReasoningEffort);
  elements.reasoningSummarySelector.addEventListener('change', updateReasoningSummary);
  elements.fontSizeSelector.addEventListener('change', updateFontSize);
  elements.fontFamilySelector.addEventListener('change', updateFontFamily);
  elements.customFontFamilyInput.addEventListener('input', updateFontFamily);
  elements.themeSelector.addEventListener('change', updateTheme);
  elements.addModelBtn.addEventListener('click', addModelField);
  elements.providerBaseUrl.addEventListener('input', updateEndpointPreview);
  elements.providerAvatarEmoji.addEventListener('input', updateAvatarPreview);
  elements.providerAvatarChoices.addEventListener('click', handleAvatarChoice);
  elements.providerAvatarCustom.addEventListener('click', toggleAvatarInput);
  elements.providerAvatarClear.addEventListener('click', clearProviderAvatar);
  elements.providerApiType.addEventListener('change', updateEndpointPreview);
  elements.checkConnectionBtn.addEventListener('click', checkConnection);
  elements.providerApiKey.addEventListener('input', resetConnectionCheck);
  elements.toggleApiKey.addEventListener('click', toggleApiKey);
  elements.providerSaveBtn.addEventListener('click', saveProvider);
  elements.promptSaveBtn.addEventListener('click', savePrompt);
  elements.providerDeleteBtn.addEventListener('click', handleDeleteProvider);
  elements.promptDeleteBtn.addEventListener('click', handleDeletePrompt);
  elements.providerCancelBtn.addEventListener('click', () =>
    requestCloseDialog(elements.providerModal)
  );
  elements.promptCancelBtn.addEventListener('click', () =>
    requestCloseDialog(elements.promptModal)
  );
  [elements.providerModal, elements.promptModal].forEach((dialog) => {
    dialog
      .querySelector('.modal-close-btn')
      .addEventListener('click', () => requestCloseDialog(dialog));
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      requestCloseDialog(dialog);
    });
    dialog.addEventListener('click', handleDialogBackdrop);
    dialog.addEventListener('input', clearDialogError);
  });
  elements.confirmModal
    .querySelector('.modal-close-btn')
    .addEventListener('click', () => resolveConfirmation(false));
  elements.confirmCancel.addEventListener('click', () => resolveConfirmation(false));
  elements.confirmAccept.addEventListener('click', () => resolveConfirmation(true));
  elements.confirmModal.addEventListener('cancel', (event) => {
    event.preventDefault();
    resolveConfirmation(false);
  });
  elements.providerForm.addEventListener('submit', (event) => {
    event.preventDefault();
    saveProvider();
  });
  elements.promptForm.addEventListener('submit', (event) => {
    event.preventDefault();
    savePrompt();
  });
  window.addEventListener('pagehide', flushPendingSave);
  window.addEventListener('hashchange', showSettingsSection);
  chrome.storage.onChanged.addListener(handleConfigurationChange);
}

function showSettingsSection() {
  const sections = Array.from(document.querySelectorAll('.options-main > section'));
  const section = sections.find((item) => `#${item.id}` === location.hash) || sections[0];
  if (location.hash !== `#${section.id}`) history.replaceState(null, '', `#${section.id}`);
  sections.forEach((item) => { item.hidden = item !== section; });
  document.querySelectorAll('.settings-nav a').forEach((link) => {
    if (link.hash === `#${section.id}`) {
      link.setAttribute('aria-current', 'page');
      link.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } else link.removeAttribute('aria-current');
  });
  // Hash navigation can otherwise keep the scroll position of a long section.
  window.scrollTo(0, 0);
}

// ===== Storage and feedback =====
async function loadConfig() {
  try {
    const synced = await readSyncConfig();
    if (synced) {
      config = GenerationSettings.migrate({ ...structuredClone(DEFAULT_CONFIG), ...synced });
    } else {
      const local = await chrome.storage.local.get(['config']);
      if (local.config) {
        config = GenerationSettings.migrate({ ...structuredClone(DEFAULT_CONFIG), ...local.config });
        await writeSyncConfig(config);
        await chrome.storage.local.remove(['config']);
      }
    }
    await GenerationSettings.withLock(async () => {
      const latest = await readSyncConfig();
      const migrated = GenerationSettings.migrate({ ...structuredClone(DEFAULT_CONFIG), ...(latest || config) });
      if (!sameValue(latest, migrated)) await writeSyncConfig(migrated);
      config = migrated;
    });
  } catch (error) {
    console.error('Loading configuration:', error);
    showNotification(error.name === 'SyncQuotaError' ? error.message : 'Could not load settings. Reload this page to try again.', 'error');
  }
}

function setSaveStatus(text, status = '') {
  if (!elements.saveStatus) return;
  clearTimeout(saveFeedbackTimer);
  elements.saveStatus.textContent = text;
  elements.saveStatus.dataset.state = status;
  elements.saveBtn.classList.toggle('hidden', status !== 'error');
  if (status === 'saved') {
    saveFeedbackTimer = setTimeout(() => setSaveStatus('Changes save automatically'), 3000);
  }
}

function queueSave(key) {
  pendingPreferenceKeys.add(key);
  clearTimeout(saveTimer);
  setSaveStatus('Saving changes…', 'saving');
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveConfig();
  }, 450);
}

function flushPendingSave() {
  if (saveTimer === null) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  saveConfig();
}

async function saveCurrentConfig() {
  await saveConfig();
}

let lastSaveError = '';

async function saveConfig(candidate = config, replace = false) {
  lastSaveError = '';
  clearTimeout(saveTimer);
  saveTimer = null;
  const snapshot = GenerationSettings.migrate(candidate);
  const baseline = structuredClone(config);
  const parameterChanges = replace ? new Map() : new Map(pendingParameterChanges);
  const revision = ++saveRevision;
  setSaveStatus('Saving changes…', 'saving');
  // Merge just the edited fields with the latest sync configuration. A model
  // selected in the sidebar must not be overwritten by an older settings tab.
  const changedKeys = replace
    ? Object.keys(snapshot)
    : candidate === config
      ? []
      : Object.keys(snapshot).filter(
          (key) => !sameValue(snapshot[key], config[key])
        );
  const keys = Array.from(new Set([...changedKeys, ...pendingPreferenceKeys]));
  let written;
  const write = saveQueue.then(() => GenerationSettings.withLock(async () => {
    const latest = await readSyncConfig();
    written = GenerationSettings.migrate({ ...structuredClone(DEFAULT_CONFIG), ...(latest || config) });
    keys.forEach((key) => {
      written[key] = key === 'providers' && !replace ? mergeConfigEdit(baseline[key], snapshot[key], written[key]) : snapshot[key];
    });
    parameterChanges.forEach((change) => applyParameterChange(written, change));
    repairSelection(written);
    await writeSyncConfig(written);
  }));
  saveQueue = write.catch(() => {});
  try {
    await write;
    keys.forEach((key) => {
      if (sameValue(config[key], snapshot[key])) pendingPreferenceKeys.delete(key);
    });
    const unsaved = Object.fromEntries(
      Array.from(pendingPreferenceKeys).map((key) => [key, config[key]])
    );
    if (replace) pendingParameterChanges.clear();
    parameterChanges.forEach((change, key) => { if (pendingParameterChanges.get(key) === change) pendingParameterChanges.delete(key); });
    config = { ...written, ...unsaved };
    pendingParameterChanges.forEach((change) => applyParameterChange(config, change));
    if (revision === saveRevision) setSaveStatus('All changes saved', 'saved');
    return true;
  } catch (error) {
    console.error('Saving configuration:', error);
    lastSaveError = error.name === 'SyncQuotaError' ? error.message : '';
    if (revision === saveRevision) {
      setSaveStatus(error.name === 'SyncQuotaError' ? error.message : 'Could not save changes', 'error');
    }
    return false;
  }
}

async function handleConfigurationChange(changes, area) {
  if (area !== 'sync' || !changes.config?.newValue) return;
  let synced;
  try {
    synced = await resolveSyncedConfigChange(changes);
  } catch (error) {
    console.error('Configuration sync error:', error);
    return;
  }
  if (!synced) return;
  const unsaved = Object.fromEntries(
    Array.from(pendingPreferenceKeys).map((key) => [key, config[key]])
  );
  config = GenerationSettings.migrate({ ...structuredClone(DEFAULT_CONFIG), ...synced, ...unsaved });
  pendingParameterChanges.forEach((change) => applyParameterChange(config, change));
  applyTheme();
  updateFontPreview();
  const editing = document.activeElement?.matches('input, textarea, select');
  if (!elements.providerModal.open && !elements.promptModal.open && !elements.confirmModal.open) {
    renderProviders();
    renderPrompts();
    if (!pendingPreferenceKeys.size && !editing) renderParameters();
  }
}

// ===== Rendering =====
function renderUI() {
  renderProviders();
  renderPrompts();
  renderParameters();
  applyTheme();
  updateFontPreview();
}

function renderProviders() {
  elements.providersList.replaceChildren();
  if (!config.providers.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const title = document.createElement('strong');
    title.textContent = 'Your first model starts here';
    const text = document.createElement('span');
    text.textContent = 'Add a provider, enter its API key, and choose the models you want to use.';
    empty.append(title, text);
    elements.providersList.appendChild(empty);
  }
  config.providers.forEach((provider) =>
    elements.providersList.appendChild(createProviderElement(provider))
  );
}

function createProviderElement(provider) {
  const item = document.createElement('div');
  item.className = 'provider-item';
  const info = document.createElement('div');
  info.className = 'provider-info';
  const name = document.createElement('div');
  name.className = 'provider-name';
  const avatar = document.createElement('span');
  avatar.className = 'provider-avatar';
  renderProviderAvatar(avatar, provider);
  name.append(avatar, document.createTextNode(provider.name));
  const badge = document.createElement('span');
  badge.className = 'provider-api';
  badge.textContent = provider.apiType === 'responses'
    ? provider.serverConversation ? 'Responses · Server session' : 'Responses'
    : 'Chat Completions';
  name.appendChild(badge);
  const details = document.createElement('div');
  details.className = 'provider-details';
  details.textContent = normalizeBaseUrl(provider.baseUrl || '');
  const models = document.createElement('div');
  models.className = 'provider-models';
  provider.models.slice(0, 3).forEach((model) => {
    const tag = document.createElement('span');
    tag.className = 'model-tag';
    tag.textContent = model.name;
    tag.title = `${model.name} · ${model.id}`;
    models.appendChild(tag);
  });
  if (provider.models.length > 3) {
    const more = document.createElement('span');
    more.className = 'model-tag';
    more.textContent = `+${provider.models.length - 3} more`;
    models.appendChild(more);
  }
  models.setAttribute('aria-label', `${provider.models.length} configured models`);
  info.append(name, details, models, createAccessNotice(provider));
  const actions = createItemActions(
    () => openProviderModal(provider),
    provider.name,
    () => handleDeleteProvider(provider.id)
  );
  item.append(info, actions);
  return item;
}

// Settings sync between devices, host permissions do not. A provider that was
// allowed elsewhere (or imported) needs allowing here too.
function createAccessNotice(provider) {
  const notice = document.createElement('div');
  notice.className = 'provider-access hidden';
  const text = document.createElement('span');
  text.textContent = 'Not yet allowed on this device. Some providers need it to respond.';
  const allow = document.createElement('button');
  allow.type = 'button';
  allow.className = 'btn btn-small';
  allow.textContent = 'Allow access';
  allow.setAttribute('aria-label', `Allow access to ${provider.name}`);
  allow.addEventListener('click', async () => {
    if (await requestProviderAccess([provider.baseUrl])) {
      notice.classList.add('hidden');
      showNotification(`${provider.name} is allowed on this device.`);
    } else {
      showNotification('Chrome did not grant access.', 'error');
    }
  });
  notice.append(text, allow);
  hasProviderAccess(provider.baseUrl).then((granted) => notice.classList.toggle('hidden', granted));
  return notice;
}

// Drop host access that no remaining provider uses
function releaseProviderAccess(baseUrl, remaining) {
  const [origin] = providerOrigins(baseUrl);
  if (!origin || remaining.some((provider) => providerOrigins(provider.baseUrl)[0] === origin)) return;
  chrome.permissions
    .remove({ origins: [origin] })
    .catch((error) => console.error('Releasing provider access:', error));
}

function createItemActions(edit, name, remove = null) {
  const actions = document.createElement('div');
  actions.className = 'provider-actions';
  [
    ['Edit', 'pen', 'btn-edit', edit],
    ['Delete', 'trash-alt', 'btn-remove', remove]
  ].forEach(([label, icon, className, handler]) => {
    if (!handler) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    const text = document.createElement('span');
    text.textContent = label;
    button.append(createIcon(icon), text);
    button.setAttribute('aria-label', `${label} ${name}`);
    button.addEventListener('click', handler);
    actions.appendChild(button);
  });
  return actions;
}

function renderPrompts() {
  elements.promptsList.replaceChildren();
  config.systemPrompts.forEach((prompt) => {
    const item = document.createElement('div');
    item.className = 'prompt-item';
    const info = document.createElement('div');
    info.className = 'prompt-info';
    const name = document.createElement('div');
    name.className = 'prompt-name';
    name.textContent = prompt.name;
    if (prompt.isDefault) {
      const badge = document.createElement('span');
      badge.className = 'prompt-default';
      badge.textContent = 'Built-in';
      name.appendChild(badge);
    }
    const preview = document.createElement('div');
    preview.className = 'prompt-preview';
    preview.textContent =
      prompt.content.length > 160 ? `${prompt.content.slice(0, 160)}…` : prompt.content;
    info.append(name, preview);
    item.appendChild(info);
    if (!prompt.isDefault)
      item.appendChild(
        createItemActions(
          () => openPromptModal(prompt),
          prompt.name
        )
      );
    elements.promptsList.appendChild(item);
  });
}

// Merge only edited provider/model fields with the latest version under the lock.
function mergeConfigEdit(base, mine, latest) {
  if (sameValue(base, mine)) return structuredClone(latest);
  if (Array.isArray(base) && Array.isArray(mine) && Array.isArray(latest) &&
      [...base, ...mine, ...latest].every((item) => item && typeof item.id === 'string')) {
    const before = new Map(base.map((item) => [item.id, item]));
    const edited = new Map(mine.map((item) => [item.id, item]));
    const current = new Map(latest.map((item) => [item.id, item]));
    return [...new Set([...mine.map((item) => item.id), ...latest.map((item) => item.id)])]
      .filter((id) => edited.has(id) || !before.has(id))
      .map((id) => mergeConfigEdit(before.get(id), edited.get(id), current.get(id)))
      .filter(Boolean);
  }
  if (base && mine && latest && !Array.isArray(mine) && typeof mine === 'object' && typeof latest === 'object') {
    const result = {};
    new Set([...Object.keys(base), ...Object.keys(mine), ...Object.keys(latest)]).forEach((key) => {
      const value = mergeConfigEdit(base[key], mine[key], latest[key]);
      if (value !== undefined) result[key] = value;
    });
    return result;
  }
  return structuredClone(mine);
}

function generationTarget(configuration = config, scope = generationScope, create = false) {
  if (scope === 'global') return configuration;
  let ids;
  try { ids = JSON.parse(scope); } catch { return null; }
  const provider = configuration.providers.find((item) => item.id === ids[0]);
  const owner = ids.length === 2 ? provider?.models.find((item) => item.id === ids[1]) : provider;
  if (!owner) return null;
  if (create) owner.parameters ||= {};
  return owner.parameters || {};
}

function effectiveGeneration() {
  let ids = [];
  try { if (generationScope !== 'global') ids = JSON.parse(generationScope); } catch {}
  const provider = config.providers.find((item) => item.id === ids[0]);
  return GenerationSettings.resolve(config, provider, ids[1]);
}

function applyParameterChange(configuration, change) {
  const target = generationTarget(configuration, change.scope, true);
  if (!target) return;
  if (change.remove) delete target[change.key];
  else target[change.key] = change.value;
}

function setGenerationParameter(key, value, remove = false) {
  const change = { scope: generationScope, key, value, remove };
  applyParameterChange(config, change);
  pendingParameterChanges.set(JSON.stringify([generationScope, key]), change);
  queueSave('generationVersion');
  renderGenerationParameters();
}

function handleGenerationScopeChange() {
  generationScope = elements.generationScope.value;
  renderGenerationParameters();
}

function resetGenerationScope() {
  GenerationSettings.KEYS.forEach((key) => setGenerationParameter(key, GenerationSettings.DEFAULTS[key], generationScope !== 'global'));
}

function updateReasoningContext() {
  setGenerationParameter('reasoning_context', elements.reasoningContextSelector.value || null);
}

function renderGenerationParameters() {
  const selector = elements.generationScope;
  if (!selector) return;
  const options = [new Option('Default for new providers', 'global')];
  config.providers.forEach((provider) => {
    options.push(new Option(provider.name, JSON.stringify([provider.id])));
    provider.models.forEach((model) => options.push(new Option(`${provider.name} / ${model.name}`, JSON.stringify([provider.id, model.id]))));
  });
  selector.replaceChildren(...options);
  if (!options.some((option) => option.value === generationScope)) generationScope = 'global';
  selector.value = generationScope;
  const { values, origins } = effectiveGeneration();
  const target = generationTarget();
  const controls = {
    stream: elements.streamSelector, temperature: elements.temperatureSlider,
    max_completion_tokens: elements.maxCompletionTokensInput,
    reasoning_effort: elements.reasoningEffortSelector, reasoning_summary: elements.reasoningSummarySelector,
    reasoning_context: elements.reasoningContextSelector
  };
  elements.streamSelector.checked = values.stream;
  renderTemperature();
  if (document.activeElement !== elements.maxCompletionTokensInput) {
    elements.maxCompletionTokensInput.value = values.max_completion_tokens ?? '';
  }
  elements.reasoningEffortSelector.value = values.reasoning_effort || '';
  elements.reasoningSummarySelector.value = values.reasoning_summary || 'off';
  elements.reasoningContextSelector.value = values.reasoning_context || '';
  Object.entries(controls).forEach(([key, control]) => {
    const container = control.closest('.parameter-group, .setting-row');
    let mode = container.querySelector('.parameter-mode');
    let origin = container.querySelector('.parameter-origin');
    if (!mode) {
      mode = document.createElement('select');
      mode.className = 'select-input parameter-mode';
      mode.setAttribute('aria-label', `${key.replaceAll('_', ' ')} override`);
      mode.append(new Option('Inherit', 'inherit'));
      if (key !== 'stream') mode.append(new Option('Use model default (not sent)', 'default'));
      mode.append(new Option('Custom', 'custom'));
      mode.addEventListener('change', () => {
        const fallback = key === 'temperature' ? 0.7 : key === 'max_completion_tokens' ? 4096 : key === 'reasoning_effort' ? 'medium' : key === 'reasoning_summary' ? 'auto' : key === 'reasoning_context' ? 'auto' : true;
        setGenerationParameter(key, mode.value === 'default' ? null : effectiveGeneration().values[key] ?? fallback, mode.value === 'inherit');
      });
      origin = document.createElement('small');
      origin.className = 'parameter-description parameter-origin';
      container.append(mode, origin);
    }
    mode.hidden = generationScope === 'global';
    const inherited = generationScope !== 'global' && !(key in target);
    mode.value = inherited ? 'inherit' : target[key] == null && key !== 'stream' ? 'default' : 'custom';
    // Only disable controls when inherited (or the temperature slider when omitted).
    // Keeping non-inherited fields enabled allows clearing and retyping values cleanly.
    if (key === 'temperature') {
      control.disabled = inherited || values.temperature == null;
      elements.temperatureDefaultToggle.disabled = inherited;
    } else {
      control.disabled = inherited;
    }
    origin.textContent = `Effective value from ${origins[key] || 'model default'}`;
    origin.hidden = generationScope === 'global';
  });
  elements.generationScopeHelp.textContent = 'Model overrides take priority over provider settings. Upgraded providers keep their previous values; use inherited settings to reset them.';
  elements.resetGenerationScope.textContent = generationScope === 'global' ? 'Use model defaults' : 'Use inherited settings';
}

function renderParameters() {
  renderGenerationParameters();
  elements.fontSizeSelector.value = config.fontSize || '14px';
  const fonts = Array.from(elements.fontFamilySelector.options).map((option) => option.value);
  elements.fontFamilySelector.value = !config.fontFamily
    ? fonts[0]
    : fonts.includes(config.fontFamily)
      ? config.fontFamily
      : 'custom';
  elements.customFontFamilyInput.value =
    elements.fontFamilySelector.value === 'custom' ? config.fontFamily : '';
  toggleCustomFontInputVisibility();
  elements.themeSelector.querySelectorAll('input').forEach((radio) => {
    radio.checked = radio.value === (config.theme || 'system');
  });
  elements.maxTokensError.classList.add('hidden');
  elements.maxCompletionTokensInput.removeAttribute('aria-invalid');
}

// ===== Dialogs =====
function dialogValues(dialog) {
  return JSON.stringify(
    Array.from(dialog.querySelectorAll('input, textarea, select')).map((field) =>
      field.type === 'checkbox' ? field.checked : field.value
    )
  );
}

function openDialog(dialog) {
  dialog.querySelector('.modal-error')?.classList.add('hidden');
  dialogSnapshot = dialogValues(dialog);
  dialogOpener = document.activeElement;
  dialog.showModal();
  dialog.querySelector('input, textarea')?.focus();
}

function restoreDialogFocus(fallback) {
  const target = [dialogOpener, fallback, document.querySelector('.settings-nav [aria-current]')]
    .find((element) => element?.isConnected && element.getClientRects().length);
  target?.focus();
}

async function requestCloseDialog(dialog) {
  if (dialogBusy || elements.confirmModal.open) return;
  if (dialogValues(dialog) !== dialogSnapshot) {
    const discard = await confirmAction(
      'Discard changes?',
      'Your edits in this dialog have not been saved.',
      'Discard changes'
    );
    if (!discard) return;
  }
  if (dialog === elements.providerModal) closeProviderModal();
  else closePromptModal();
}

function handleDialogBackdrop(event) {
  const dialog = event.currentTarget;
  if (event.target !== dialog) return;
  const bounds = dialog.getBoundingClientRect();
  if (
    event.clientX < bounds.left ||
    event.clientX > bounds.right ||
    event.clientY < bounds.top ||
    event.clientY > bounds.bottom
  )
    requestCloseDialog(dialog);
}

function clearDialogError(event) {
  event.currentTarget.querySelector('.modal-error')?.classList.add('hidden');
}

function showDialogError(dialog, text) {
  const error = dialog.querySelector('.modal-error');
  error.textContent = text;
  error.classList.remove('hidden');
}

function setDialogBusy(dialog, busy, label = 'Saving…') {
  dialogBusy = busy;
  dialog.setAttribute('aria-busy', String(busy));
  const saveButton = dialog.querySelector('.btn-primary');
  saveButton.textContent = busy ? label : dialog === elements.providerModal ? 'Save provider' : 'Save role';
  dialog.querySelectorAll('button').forEach((button) => {
    button.disabled = busy;
  });
  dialog.querySelectorAll('input, textarea, select').forEach((field) => {
    field.disabled = busy;
  });
  if (!busy && dialog === elements.providerModal) {
    elements.providerServerConversation.disabled = elements.providerApiType.value !== 'responses';
  }
}

function confirmAction(title, description, label = 'Continue') {
  if (confirmResolver) return Promise.resolve(false);
  elements.confirmTitle.textContent = title;
  elements.confirmDescription.textContent = description;
  elements.confirmAccept.textContent = label;
  elements.confirmModal.showModal();
  elements.confirmCancel.focus();
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

function resolveConfirmation(accepted) {
  elements.confirmModal.close();
  const resolve = confirmResolver;
  confirmResolver = null;
  resolve?.(accepted);
}

// ===== Provider management =====
function sanitizeInput(input) {
  return input.trim();
}

function normalizeBaseUrl(url) {
  return url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/(chat\/completions|responses)$/, '');
}

function openProviderModal(provider = null) {
  if (dialogBusy) return;
  editingProviderId = provider?.id || null;
  document.getElementById('providerModalTitle').textContent = provider
    ? 'Edit provider'
    : 'Connect a provider';
  elements.providerForm.reset();
  elements.providerName.value = provider?.name || '';
  elements.providerAvatarEmoji.value = normalizeAvatarEmoji(provider?.avatarEmoji);
  setAvatarInputMode(Boolean(elements.providerAvatarEmoji.value && !isPresetAvatar(elements.providerAvatarEmoji.value)));
  elements.providerBaseUrl.value = provider?.baseUrl || '';
  elements.providerApiKey.value = provider?.apiKey || '';
  elements.providerApiType.value = provider?.apiType === 'responses' ? 'responses' : 'chat';
  elements.providerServerConversation.checked = provider?.serverConversation === true;
  if (elements.providerThinkTags) elements.providerThinkTags.checked = provider?.reasoningFormat === 'think-tags' || (!provider?.reasoningFormat && provider && provider.apiType !== 'responses');
  elements.providerApiKey.type = 'password';
  elements.toggleApiKey.setAttribute('aria-pressed', 'false');
  elements.toggleApiKey.setAttribute('aria-label', 'Show API key');
  elements.toggleApiKey.replaceChildren(createIcon('eye'));
  elements.providerDeleteBtn.classList.toggle('hidden', !provider);
  elements.providerDeleteBtn.setAttribute('aria-label', `Delete ${provider?.name || 'provider'}`);
  elements.providerModal.querySelector('.field-help').open = false;
  renderModelsList(provider?.models || []);
  updateEndpointPreview();
  openDialog(elements.providerModal);
}

function updateAvatarPreview() {
  const value = normalizeAvatarEmoji(elements.providerAvatarEmoji.value);
  const valid = validAvatarEmoji(elements.providerAvatarEmoji.value);
  elements.providerAvatarEmoji.setCustomValidity(valid ? '' : 'Enter one emoji, or leave blank to use the default robot.');
  if (valid) elements.providerAvatarEmoji.removeAttribute('aria-invalid');
  else elements.providerAvatarEmoji.setAttribute('aria-invalid', 'true');
  elements.providerAvatarChoices.querySelectorAll('[data-avatar-emoji]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.avatarEmoji === value));
  });
  const customValue = valid && value && !isPresetAvatar(value);
  const showCustomValue = elements.providerAvatarEmoji.hidden && customValue;
  elements.providerAvatarCustom.classList.toggle('emoji-avatar', Boolean(showCustomValue));
  elements.providerAvatarCustom.replaceChildren(showCustomValue
    ? document.createTextNode(value)
    : createIcon(elements.providerAvatarEmoji.hidden ? 'pen' : 'list'));
  elements.providerAvatarCustom.setAttribute('aria-pressed', String(!elements.providerAvatarEmoji.hidden || Boolean(customValue)));
}

function isPresetAvatar(value) {
  return Array.from(elements.providerAvatarChoices.querySelectorAll('[data-avatar-emoji]'))
    .some((button) => button.dataset.avatarEmoji === value);
}

function setAvatarInputMode(custom) {
  elements.providerAvatarEmoji.hidden = !custom;
  elements.providerAvatarChoices.hidden = custom;
  elements.providerAvatarCustom.setAttribute('aria-expanded', String(custom));
  elements.providerAvatarCustom.setAttribute('aria-label', custom ? 'Choose a preset avatar' : 'Use a custom emoji');
  elements.providerAvatarCustom.title = custom ? 'Preset emojis' : 'Custom emoji';
  updateAvatarPreview();
}

function toggleAvatarInput() {
  const custom = elements.providerAvatarEmoji.hidden;
  setAvatarInputMode(custom);
  if (custom) {
    elements.providerAvatarEmoji.focus();
    elements.providerAvatarEmoji.select();
  }
}

function clearProviderAvatar() {
  elements.providerAvatarEmoji.value = '';
  setAvatarInputMode(false);
}

function handleAvatarChoice(event) {
  const button = event.target.closest('button[data-avatar-emoji]');
  if (!button) return;
  elements.providerAvatarEmoji.value = button.dataset.avatarEmoji;
  elements.providerAvatarEmoji.dispatchEvent(new Event('input', { bubbles: true }));
}

function closeProviderModal() {
  resetConnectionCheck();
  elements.providerModal.close();
  elements.providerForm.reset();
  editingProviderId = null;
  restoreDialogFocus(elements.addProviderBtn);
}

function renderModelsList(models) {
  elements.modelsList.replaceChildren();
  (models.length ? models : [{ name: '', id: '' }]).forEach((model) =>
    elements.modelsList.appendChild(createModelField(model.name, model.id))
  );
}

function normalizeApiKey(raw) {
  return String(raw || '').trim().replace(/^bearer\s+/i, '').trim();
}

function hasInvalidHeaderChars(value) {
  return /[^\x21-\x7e]/.test(value);
}

function createModelField(name = '', id = '') {
  const item = document.createElement('div');
  item.className = 'model-item';
  [
    ['model-name', 'Display name', 'Display name (optional)', name, false],
    ['model-id', 'Model ID', 'Model ID', id, true]
  ].forEach(([className, label, placeholder, value, required]) => {
    const field = document.createElement('label');
    field.className = 'model-field';
    const caption = document.createElement('span');
    caption.className = 'sr-only';
    caption.textContent = label;
    const input = document.createElement('input');
    input.className = className;
    input.type = 'text';
    input.placeholder = placeholder;
    input.setAttribute('aria-label', label);
    input.value = value;
    input.required = required;
    if (className === 'model-id') input.setAttribute('list', 'modelSuggestions');
    field.append(caption, input);
    item.appendChild(field);
  });
  // Picking an ID from the suggestions is usually all a model needs
  const [nameInput, idInput] = item.querySelectorAll('input');
  let syncedName = !nameInput.value.trim() || nameInput.value.trim() === idInput.value.trim();
  nameInput.addEventListener('input', () => {
    syncedName = !nameInput.value.trim();
  });
  idInput.addEventListener('input', () => {
    if (syncedName) nameInput.value = idInput.value.trim();
  });
  idInput.addEventListener('change', () => {
    if (!nameInput.value.trim()) nameInput.value = idInput.value.trim();
  });
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'btn-remove-model';
  remove.textContent = '×';
  remove.setAttribute('aria-label', 'Remove model');
  remove.addEventListener('click', () => {
    if (elements.modelsList.children.length === 1) {
      showDialogError(elements.providerModal, 'A provider needs at least one model.');
      return;
    }
    const next = item.nextElementSibling || item.previousElementSibling;
    item.remove();
    next?.querySelector('input')?.focus();
  });
  item.appendChild(remove);
  return item;
}

function addModelField() {
  const field = createModelField();
  elements.modelsList.appendChild(field);
  field.querySelector('input').focus();
}

function updateEndpointPreview() {
  resetConnectionCheck();
  const responses = elements.providerApiType.value === 'responses';
  elements.providerServerConversationGroup.hidden = !responses;
  elements.providerServerConversation.disabled = !responses;
  const base = normalizeBaseUrl(elements.providerBaseUrl.value);
  const endpoint =
    elements.providerApiType.value === 'responses' ? '/responses' : '/chat/completions';
  elements.endpointPreview.textContent = base
    ? `Request URL: ${base}${endpoint}`
    : '';
}

function setConnectionStatus(text, status = '') {
  elements.connectionStatus.textContent = text;
  elements.connectionStatus.dataset.state = status;
}

function resetConnectionCheck() {
  connectionCheckRevision++;
  setConnectionStatus('');
  elements.modelSuggestions.replaceChildren();
  elements.checkConnectionBtn.disabled = false;
}

// Lists the provider's models: it proves the URL and key work before the
// first chat, and fills the Model ID suggestions.
async function checkConnection() {
  const revision = ++connectionCheckRevision;
  const baseUrl = normalizeBaseUrl(elements.providerBaseUrl.value);
  const apiKey = normalizeApiKey(elements.providerApiKey.value);
  if (apiKey && hasInvalidHeaderChars(apiKey)) {
    setConnectionStatus('API key cannot contain spaces or non-ASCII characters.', 'error');
    return;
  }
  let validUrl = false;
  try {
    validUrl = ['http:', 'https:'].includes(new URL(baseUrl).protocol);
  } catch {}
  if (!validUrl) {
    setConnectionStatus('Enter an HTTP or HTTPS Base URL first.', 'error');
    return;
  }
  // Ask before anything is awaited: the prompt needs this click's gesture
  const access = requestProviderAccess([baseUrl]);
  const redact = (text) => (apiKey ? String(text).split(apiKey).join('[redacted]') : String(text));
  elements.checkConnectionBtn.disabled = true;
  setConnectionStatus('Checking…', 'saving');
  try {
    const allowed = await access;
    if (revision !== connectionCheckRevision) return;
    if (!allowed) {
      setConnectionStatus('Chrome did not grant access to this provider.', 'error');
      return;
    }
    const response = await fetch(`${baseUrl}/models`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(15000)
    });
    if (revision !== connectionCheckRevision) return;
    if (!response.ok) {
      const rawText = await response.text().catch(() => '');
      if (revision !== connectionCheckRevision) return;
      let payload = {};
      if (rawText) {
        try { payload = JSON.parse(rawText); } catch {}
      }
      const detail = redact(
        payload?.error?.message ||
        (typeof payload?.error === 'string' ? payload.error : '') ||
        payload?.message ||
        payload?.detail ||
        rawText.trim().slice(0, 200) ||
        response.statusText ||
        ''
      );
      setConnectionStatus(
        [401, 403].includes(response.status)
          ? `The provider rejected this API key (${response.status}).`
          : response.status === 404
            ? 'The provider answered but does not list models. Enter model IDs by hand.'
            : `The provider answered ${response.status}${detail ? `: ${detail}` : ''}.`,
        response.status === 404 ? 'warning' : 'error'
      );
      return;
    }
    const payload = await response.json();
    if (revision !== connectionCheckRevision) return;
    const listed = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : [];
    const ids = [...new Set(listed.map((model) => model?.id || model?.name).filter((id) => typeof id === 'string' && id))].sort();
    elements.modelSuggestions.replaceChildren(
      ...ids.map((id) => Object.assign(document.createElement('option'), { value: id }))
    );
    setConnectionStatus(
      ids.length
        ? `Connected · ${ids.length} model${ids.length === 1 ? '' : 's'} available. Pick from the suggestions in a Model ID field.`
        : 'Connected. The provider did not list any models.',
      'saved'
    );
  } catch (error) {
    if (revision !== connectionCheckRevision) return;
    setConnectionStatus(
      error.name === 'TimeoutError'
        ? 'The provider did not answer within 15 seconds.'
        : 'Could not reach the provider. Check the Base URL and your connection.',
      'error'
    );
  } finally {
    if (revision === connectionCheckRevision) elements.checkConnectionBtn.disabled = false;
  }
}

function toggleApiKey() {
  const visible = elements.providerApiKey.type === 'password';
  elements.providerApiKey.type = visible ? 'text' : 'password';
  elements.toggleApiKey.setAttribute('aria-pressed', String(visible));
  elements.toggleApiKey.setAttribute('aria-label', visible ? 'Hide API key' : 'Show API key');
  elements.toggleApiKey.replaceChildren(createIcon(visible ? 'eye-slash' : 'eye'));
}

async function saveProvider() {
  if (!validAvatarEmoji(elements.providerAvatarEmoji.value)) setAvatarInputMode(true);
  if (dialogBusy || !elements.providerForm.checkValidity()) {
    elements.providerForm.reportValidity();
    return;
  }
  const apiKey = normalizeApiKey(elements.providerApiKey.value);
  if (apiKey && hasInvalidHeaderChars(apiKey)) {
    showDialogError(
      elements.providerModal,
      'API key cannot contain spaces or non-ASCII characters. Check for extra text or quotes.'
    );
    return;
  }
  const data = {
    id: editingProviderId || crypto.randomUUID(),
    name: sanitizeInput(elements.providerName.value),
    avatarEmoji: normalizeAvatarEmoji(elements.providerAvatarEmoji.value),
    baseUrl: normalizeBaseUrl(elements.providerBaseUrl.value),
    apiKey,
    apiType: elements.providerApiType.value === 'responses' ? 'responses' : 'chat',
    serverConversation: elements.providerApiType.value === 'responses' && elements.providerServerConversation.checked,
    reasoningFormat: elements.providerThinkTags?.checked ? 'think-tags' : 'structured',
    models: Array.from(elements.modelsList.querySelectorAll('.model-item')).map((item) => {
      const id = item.querySelector('.model-id').value.trim();
      const previous = config.providers.find((provider) => provider.id === editingProviderId)?.models.find((model) => model.id === id);
      return {
        name: item.querySelector('.model-name').value.trim() || id, id,
        ...(previous?.parameters ? { parameters: structuredClone(previous.parameters) } : {})
      };
    })
  };
  if (
    !data.name ||
    !data.apiKey ||
    !data.models.length ||
    data.models.some((model) => !model.id)
  ) {
    showDialogError(
      elements.providerModal,
      'Enter a provider name, API key, and at least one complete model.'
    );
    return;
  }
  try {
    const url = new URL(data.baseUrl);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error('Invalid URL');
  } catch {
    showDialogError(
      elements.providerModal,
      'Enter an HTTP or HTTPS API root without query parameters, credentials, or a fragment.'
    );
    return;
  }
  if (new Set(data.models.map((model) => model.id)).size !== data.models.length) {
    showDialogError(elements.providerModal, 'Each model ID must be unique within this provider.');
    return;
  }
  // Ask before anything is awaited: the prompt needs this click's gesture
  const access = requestProviderAccess([data.baseUrl]);
  setDialogBusy(elements.providerModal, true);
  try {
    if (!(await access)) {
      showDialogError(
        elements.providerModal,
        'Chrome did not grant access to this provider. Save again to allow access.'
      );
      return;
    }
    const candidate = structuredClone(config);
    const index = candidate.providers.findIndex((provider) => provider.id === data.id);
    const previousUrl = candidate.providers[index]?.baseUrl;
    if (candidate.providers[index]?.parameters) data.parameters = candidate.providers[index].parameters;
    if (index === -1) candidate.providers.push(data);
    else candidate.providers[index] = data;
    repairSelection(candidate);
    if (!(await saveConfig(candidate))) {
      showDialogError(
        elements.providerModal,
        lastSaveError || 'Could not save this provider. Your edits are still here; try saving again.'
      );
      return;
    }
    if (previousUrl) releaseProviderAccess(previousUrl, candidate.providers);
    renderProviders();
    closeProviderModal();
  } catch (error) {
    console.error('Saving provider:', error);
    showDialogError(elements.providerModal, 'Could not save this provider. Please try again.');
  } finally {
    setDialogBusy(elements.providerModal, false);
  }
}

function repairSelection(candidate) {
  const provider = candidate.providers.find((item) => item.id === candidate.selectedProvider);
  if (
    !provider?.models.some((model) => `${model.id} - ${provider.id}` === candidate.selectedModel)
  ) {
    candidate.selectedModel = null;
    candidate.selectedProvider = null;
  }
  if (!candidate.systemPrompts.some((prompt) => prompt.id === candidate.selectedSystemPrompt))
    candidate.selectedSystemPrompt = 'default';
}

async function deleteProvider(id) {
  const provider = config.providers.find((item) => item.id === id);
  if (
    !provider ||
    !(await confirmAction(
      'Delete provider?',
      `Remove “${provider.name}” and its models? Your saved conversations will remain.`,
      'Delete provider'
    ))
  )
    return;
  const candidate = structuredClone(config);
  candidate.providers = candidate.providers.filter((item) => item.id !== id);
  repairSelection(candidate);
  const inDialog = elements.providerModal.open;
  if (inDialog) setDialogBusy(elements.providerModal, true, 'Deleting…');
  else {
    dialogBusy = true;
    elements.providersList.querySelectorAll('button').forEach((button) => { button.disabled = true; });
  }
  try {
    if (await saveConfig(candidate)) {
      releaseProviderAccess(provider.baseUrl, candidate.providers);
      renderProviders();
      return true;
    }
    if (inDialog) showDialogError(elements.providerModal, 'Provider was not deleted. Try again.');
    else showNotification('Provider was not deleted. Try again.', 'error');
  } finally {
    if (inDialog) setDialogBusy(elements.providerModal, false);
    else {
      dialogBusy = false;
      elements.providersList.querySelectorAll('button').forEach((button) => { button.disabled = false; });
    }
  }
}

async function handleDeleteProvider(id) {
  if (dialogBusy) return;
  const providerId = typeof id === 'string' ? id : editingProviderId;
  try {
    if (await deleteProvider(providerId) && elements.providerModal.open) closeProviderModal();
  } catch (error) {
    console.error('Deleting provider:', error);
    if (elements.providerModal.open) showDialogError(elements.providerModal, 'Could not delete this provider. Please try again.');
    else showNotification('Could not delete this provider. Please try again.', 'error');
  }
}

// ===== Assistant roles =====
function openPromptModal(prompt = null) {
  editingPromptId = prompt?.id || null;
  document.getElementById('promptModalTitle').textContent = prompt
    ? 'Edit assistant role'
    : 'Add assistant role';
  elements.promptForm.reset();
  elements.promptName.value = prompt?.name || '';
  elements.promptContent.value = prompt?.content || '';
  elements.promptDeleteBtn.classList.toggle('hidden', !prompt || prompt.isDefault);
  elements.promptDeleteBtn.setAttribute('aria-label', `Delete ${prompt?.name || 'role'}`);
  openDialog(elements.promptModal);
}

function closePromptModal() {
  elements.promptModal.close();
  elements.promptForm.reset();
  editingPromptId = null;
  restoreDialogFocus(elements.addPromptBtn);
}

async function savePrompt() {
  if (dialogBusy || !elements.promptForm.checkValidity()) {
    elements.promptForm.reportValidity();
    return;
  }
  const data = {
    id: editingPromptId || crypto.randomUUID(),
    name: elements.promptName.value.trim(),
    content: elements.promptContent.value.trim()
  };
  if (!data.name || !data.content) {
    showDialogError(elements.promptModal, 'Enter a name and instructions for this role.');
    return;
  }
  setDialogBusy(elements.promptModal, true);
  try {
    const candidate = structuredClone(config);
    const index = candidate.systemPrompts.findIndex((prompt) => prompt.id === data.id);
    if (index === -1) candidate.systemPrompts.push(data);
    else candidate.systemPrompts[index] = data;
    if (!(await saveConfig(candidate))) {
      showDialogError(
        elements.promptModal,
        lastSaveError || 'Could not save this role. Your edits are still here; try again.'
      );
      return;
    }
    renderPrompts();
    closePromptModal();
  } finally {
    setDialogBusy(elements.promptModal, false);
  }
}

async function deletePrompt(id) {
  const prompt = config.systemPrompts.find((item) => item.id === id);
  if (
    !prompt ||
    prompt.isDefault ||
    !(await confirmAction('Delete assistant role?', `Remove “${prompt.name}”?`, 'Delete role'))
  )
    return;
  const candidate = structuredClone(config);
  candidate.systemPrompts = candidate.systemPrompts.filter((item) => item.id !== id);
  repairSelection(candidate);
  setDialogBusy(elements.promptModal, true, 'Deleting…');
  try {
    if (await saveConfig(candidate)) {
      renderPrompts();
      return true;
    }
    showDialogError(elements.promptModal, 'Role was not deleted. Try again.');
  } finally {
    setDialogBusy(elements.promptModal, false);
  }
}

async function handleDeletePrompt() {
  if (dialogBusy) return;
  try {
    if (await deletePrompt(editingPromptId)) closePromptModal();
  } catch (error) {
    console.error('Deleting role:', error);
    showDialogError(elements.promptModal, 'Could not delete this role. Please try again.');
  }
}

// ===== Parameters and appearance =====
function isTemperatureOmitted() {
  return effectiveGeneration().values.temperature == null;
}

function renderTemperature() {
  const omitted = isTemperatureOmitted();
  elements.temperatureDefaultToggle.checked = omitted;
  elements.temperatureSlider.disabled = omitted;
  elements.temperatureSlider.value = omitted ? '0.7' : String(effectiveGeneration().values.temperature);
  elements.temperatureValue.textContent = omitted ? 'Model default' : String(effectiveGeneration().values.temperature);
}

function updateTemperatureMode() {
  const value = elements.temperatureDefaultToggle.checked
    ? null
    : Number(elements.temperatureSlider.value);
  renderTemperature();
  setGenerationParameter('temperature', value);
}

function updateMaxCompletionTokens() {
  const value = elements.maxCompletionTokensInput.value.trim();
  const valid = value === '' || (/^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)));
  elements.maxTokensError.classList.toggle('hidden', valid);
  elements.maxCompletionTokensInput.setAttribute('aria-invalid', String(!valid));
  if (!valid) {
    elements.maxTokensError.textContent =
      'Enter a positive whole number, or leave empty for the model default.';
    return;
  }
  setGenerationParameter('max_completion_tokens', value ? Number(value) : null);
}

function updateStream() {
  setGenerationParameter('stream', elements.streamSelector.checked);
}
function updateReasoningEffort() {
  setGenerationParameter('reasoning_effort', elements.reasoningEffortSelector.value || null);
}
function updateReasoningSummary() {
  setGenerationParameter('reasoning_summary', elements.reasoningSummarySelector.value === 'off' ? null : elements.reasoningSummarySelector.value);
}
function updateFontSize() {
  config.fontSize = elements.fontSizeSelector.value;
  updateFontPreview();
  queueSave('fontSize');
}
function toggleCustomFontInputVisibility() {
  elements.customFontFamilyInput.classList.toggle(
    'hidden',
    elements.fontFamilySelector.value !== 'custom'
  );
}
function updateFontFamily() {
  toggleCustomFontInputVisibility();
  config.fontFamily =
    elements.fontFamilySelector.value === 'custom'
      ? elements.customFontFamilyInput.value.trim()
      : elements.fontFamilySelector.value;
  updateFontPreview();
  queueSave('fontFamily');
}
function updateFontPreview() {
  elements.fontPreview.style.setProperty('--preview-font-size', config.fontSize || '14px');
  elements.fontPreview.style.setProperty(
    '--preview-font-family',
    config.fontFamily || 'system-ui, sans-serif'
  );
}
function applyTheme() {
  applyThemeClass(config.theme);
  cacheAppearance(config);
}
function updateTheme(event) {
  config.theme = event.target.value;
  applyTheme();
  queueSave('theme');
}

// ===== Backup and import =====
function exportConfig() {
  const exported = structuredClone(config);
  if (!elements.exportKeys.checked)
    exported.providers.forEach((provider) => {
      provider.apiKey = '';
    });
  const blob = new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'sidemind-config.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showNotification(
    elements.exportKeys.checked
      ? 'Configuration exported with API keys.'
      : 'Configuration exported without API keys.'
  );
}

async function importConfig(event) {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    if (file.size > 1024 * 1024)
      throw new Error('This file is too large for a configuration backup.');
    const imported = JSON.parse(await file.text());
    if (!validateConfig(imported))
      throw new Error('This file does not contain a valid SideMind configuration.');
    const candidate = GenerationSettings.migrate({ ...structuredClone(DEFAULT_CONFIG), ...imported });
    candidate.providers = candidate.providers.map((provider) => ({
      ...provider,
      baseUrl: normalizeBaseUrl(provider.baseUrl)
    }));
    if (!candidate.systemPrompts.some((prompt) => prompt.id === 'default'))
      candidate.systemPrompts.unshift(structuredClone(DEFAULT_CONFIG.systemPrompts[0]));
    repairSelection(candidate);
    const missingKeys = candidate.providers.filter((provider) => !provider.apiKey).length;
    const accepted = await confirmAction(
      'Replace configuration?',
      `${candidate.providers.length} provider(s) · ${candidate.systemPrompts.length} role(s)\nThis replaces your current settings. Conversations will remain.${missingKeys ? `\n${missingKeys} provider(s) need an API key after import.` : ''}`,
      'Import configuration'
    );
    if (!accepted) return;
    // Still inside the click on "Import": the only chance to ask for every
    // provider at once. Declining keeps the import; each provider can be
    // allowed later from its row.
    const granted = await requestProviderAccess(candidate.providers.map((provider) => provider.baseUrl));
    if (!(await saveConfig(candidate, true))) {
      showNotification(
        lastSaveError || 'Import could not be saved. Your current configuration is unchanged.',
        'error'
      );
      return;
    }
    renderUI();
    showNotification(
      granted
        ? 'Configuration imported.'
        : 'Configuration imported. Allow access for each provider from its row to use it on this device.'
    );
  } catch (error) {
    console.error('Importing configuration:', error);
    showNotification(error.message || 'Could not import this file.', 'error');
  }
}

function validateConfig(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    !Array.isArray(value.providers) ||
    !Array.isArray(value.systemPrompts)
  )
    return false;
  const uniqueIds = (items) => new Set(items.map((item) => item.id)).size === items.length;
  const validText = (text) => typeof text === 'string' && Boolean(text.trim());
  const providersValid = value.providers.every((provider) => {
    if (
      !provider ||
      !validText(provider.id) ||
      !validText(provider.name) ||
      typeof provider.apiKey !== 'string' ||
      !Array.isArray(provider.models) ||
      !provider.models.length
    )
      return false;
    try {
      const url = new URL(provider.baseUrl);
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        return false;
    } catch {
      return false;
    }
    return (
      (!provider.apiType || ['chat', 'responses'].includes(provider.apiType)) &&
      (provider.avatarEmoji === undefined || validAvatarEmoji(provider.avatarEmoji)) &&
      (provider.serverConversation === undefined || (typeof provider.serverConversation === 'boolean' &&
        (!provider.serverConversation || provider.apiType === 'responses'))) &&
      (!provider.reasoningFormat || ['structured', 'think-tags'].includes(provider.reasoningFormat)) &&
      (!provider.parameters || GenerationSettings.valid(provider.parameters)) &&
      uniqueIds(provider.models) &&
      provider.models.every((model) => model && validText(model.id) && validText(model.name) && (!model.parameters || GenerationSettings.valid(model.parameters)))
    );
  });
  const promptsValid = value.systemPrompts.every(
    (prompt) =>
      prompt && validText(prompt.id) && validText(prompt.name) && typeof prompt.content === 'string'
  );
  return (
    providersValid &&
    (!value.generationVersion || value.generationVersion === GenerationSettings.VERSION) &&
    (!value.reasoning_context || ['auto', 'current_turn', 'all_turns'].includes(value.reasoning_context)) &&
    promptsValid &&
    uniqueIds(value.providers) &&
    uniqueIds(value.systemPrompts) &&
    (value.temperature == null ||
      value.temperature === '' ||
      (typeof value.temperature === 'number' &&
        value.temperature >= 0 &&
        value.temperature <= 2)) &&
    (value.max_completion_tokens == null ||
      value.max_completion_tokens === '' ||
      ((typeof value.max_completion_tokens === 'string' || typeof value.max_completion_tokens === 'number') &&
        /^[1-9]\d*$/.test(value.max_completion_tokens) &&
        Number.isSafeInteger(Number(value.max_completion_tokens)))) &&
    (value.stream == null || typeof value.stream === 'boolean') &&
    (!value.theme || ['light', 'dark', 'system'].includes(value.theme)) &&
    (!value.fontSize || ['13px', '14px', '15px', '16px'].includes(value.fontSize)) &&
    (!value.fontFamily || typeof value.fontFamily === 'string') &&
    (!value.reasoning_effort ||
      GenerationSettings.EFFORTS.includes(value.reasoning_effort)) &&
    (!value.reasoning_summary ||
      ['off', 'auto', 'concise', 'detailed'].includes(value.reasoning_summary))
  );
}

// ===== Notifications =====
function showNotification(message, type = 'info') {
  const notification = document.createElement('div');
  notification.className = `notification ${type}`;
  notification.textContent = message;
  elements.notifications.replaceChildren(notification);
  setTimeout(() => notification.remove(), 6000);
}
