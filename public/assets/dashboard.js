const byId = (id) => document.getElementById(id);
const keyForm = byId('key-form');
const keyInput = byId('gateway-key');
const connectButton = byId('connect');
const disconnectButton = byId('disconnect');
const promptInput = byId('prompt');
const sendButton = byId('send');
const refreshButton = byId('refresh');
const activityList = byId('activity-list');
const number = new Intl.NumberFormat('en-US');

let gatewayKey = '';
let usage = null;
let connecting = false;
let sending = false;
let refreshing = false;

function dollars(value) {
  return `$${String(value).replace(/(\.\d{2}\d*?)0+$/, '$1')}`;
}

function providerName(provider) {
  return { openai: 'OpenAI', gemini: 'Gemini' }[provider] ?? '';
}

async function request(path, { key, body } = {}) {
  const headers = { Accept: 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  if (body) headers['Content-Type'] = 'application/json';

  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(75_000),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    const error = new Error(result?.error?.message ?? 'The gateway did not return a usable response.');
    error.httpStatus = response.status;
    throw error;
  }
  return result;
}

function renderControls() {
  const connected = Boolean(gatewayKey);
  const exhausted = usage?.requests_remaining === 0;
  keyForm.dataset.connected = String(connected);
  keyInput.hidden = connected;
  keyInput.disabled = connecting || connected;
  connectButton.hidden = connected;
  connectButton.disabled = connecting;
  connectButton.textContent = connecting ? 'Connecting…' : 'Connect';
  disconnectButton.hidden = !connected;
  disconnectButton.disabled = sending || refreshing;
  refreshButton.disabled = !connected || sending || refreshing;
  refreshButton.textContent = refreshing ? 'Refreshing…' : 'Refresh';
  sendButton.disabled = !connected || sending || refreshing || exhausted;
  sendButton.firstChild.textContent = sending ? 'Sending… ' : 'Send request ';
  byId('send-status').textContent = exhausted
    ? 'This key has used its request budget.'
    : connected ? '' : 'Connect a gateway key to send requests.';
}

function setConnectionStatus(message, error = false) {
  const status = byId('connection-status');
  status.textContent = message;
  status.dataset.error = String(error);
}

function setUsageStatus(message = '') {
  const status = byId('usage-status');
  status.textContent = message;
  status.hidden = !message;
}

function renderUsage() {
  byId('remaining').textContent = usage ? number.format(usage.requests_remaining) : '—';
  byId('total-input').textContent = usage ? number.format(usage.input_tokens) : '—';
  byId('total-output').textContent = usage ? number.format(usage.output_tokens) : '—';
  byId('total-cost').textContent = usage ? dollars(usage.recorded_estimated_spend_usd) : '—';
  const budgetBar = byId('budget-bar');
  budgetBar.max = usage?.request_limit ?? 1;
  budgetBar.value = usage?.requests_used ?? 0;
  byId('budget-caption').textContent = usage
    ? `${number.format(usage.requests_used)} of ${number.format(usage.request_limit)} lifetime requests used`
    : 'Usage loads after connecting a key.';
  const fallbacks = usage?.fallback_requests ?? 0;
  const unknown = usage?.requests_with_unknown_usage ?? 0;
  byId('fallback-usage').hidden = fallbacks === 0;
  byId('fallback-usage').textContent = `${number.format(fallbacks)} sent to the fallback provider`;
  byId('unknown-usage').hidden = unknown === 0;
  byId('unknown-usage').textContent = `${number.format(unknown)} with unknown upstream usage`;
  renderControls();
}

function showResponse(state, message, result) {
  byId('response-panel').dataset.state = state;
  byId('response-text').textContent = message;
  byId('response-model').hidden = !result;
  byId('response-metrics').hidden = !result;
  if (!result) return;

  const origin = providerName(result.provider);
  byId('response-model').textContent = [
    result.fallback_used ? `${origin} fallback` : origin, result.model,
  ].filter(Boolean).join(' · ');
  byId('response-input').textContent = number.format(result.usage.input_tokens);
  byId('response-output').textContent = number.format(result.usage.output_tokens);
  byId('response-cost').textContent = dollars(result.usage.estimated_cost_usd);
}

function addActivity(prompt, status, detail, failed = false) {
  const item = document.createElement('li');
  const row = document.createElement('div');
  row.className = 'activity-title';
  const title = document.createElement('strong');
  const compactPrompt = prompt.replace(/\s+/g, ' ');
  title.textContent = compactPrompt.length > 36 ? `${compactPrompt.slice(0, 36)}…` : compactPrompt;
  const code = document.createElement('span');
  code.className = 'activity-code';
  code.dataset.error = String(failed);
  code.textContent = status;
  row.append(title, code);
  const description = document.createElement('p');
  description.className = 'activity-detail';
  description.textContent = detail;
  item.append(row, description);
  activityList.prepend(item);
  if (activityList.children.length > 5) activityList.lastElementChild.remove();
  byId('empty-activity').hidden = true;
}

async function checkHealth() {
  const health = byId('health');
  const label = byId('health-text');
  try {
    const result = await request('/health');
    health.dataset.state = 'online';
    label.textContent = 'Gateway online';
    const names = (result.providers ?? []).map(providerName).filter(Boolean);
    if (names.length) {
      byId('provider-route').hidden = false;
      byId('provider-route').textContent = names.length > 1
        ? `${names[0]} primary · ${names[1]} fallback`
        : `${names[0]} primary`;
    }
  } catch {
    health.dataset.state = 'offline';
    label.textContent = 'Gateway unavailable';
  }
}

async function refreshUsage() {
  setUsageStatus();
  refreshing = true;
  renderControls();
  try {
    usage = await request('/usage', { key: gatewayKey });
    renderUsage();
  } catch (error) {
    setUsageStatus(`Usage could not refresh. ${error.message}`);
  } finally {
    refreshing = false;
    renderControls();
  }
}

keyForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (connecting || gatewayKey) return;
  const key = keyInput.value.trim();
  if (!/^rgw_[A-Za-z0-9_-]{43}$/.test(key)) {
    setConnectionStatus('Enter a gateway key that starts with rgw_.', true);
    return;
  }

  connecting = true;
  setConnectionStatus('Checking key…');
  renderControls();
  try {
    usage = await request('/usage', { key });
    gatewayKey = key;
    keyInput.value = '';
    setConnectionStatus('Key connected for this session.');
    renderUsage();
    promptInput.focus();
  } catch (error) {
    setConnectionStatus(error.message, true);
  } finally {
    connecting = false;
    renderControls();
    if (!gatewayKey) keyInput.focus();
  }
});

disconnectButton.addEventListener('click', () => {
  gatewayKey = '';
  usage = null;
  promptInput.value = '';
  activityList.replaceChildren();
  byId('empty-activity').hidden = false;
  setConnectionStatus('Enter an issued gateway key to get started.');
  setUsageStatus();
  renderUsage();
  showResponse('empty', 'The model’s answer will appear here.');
  keyInput.focus();
});

for (const button of document.querySelectorAll('.example')) {
  button.addEventListener('click', () => {
    promptInput.value = button.dataset.prompt;
    promptInput.focus();
  });
}

refreshButton.addEventListener('click', refreshUsage);
byId('prompt-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const prompt = promptInput.value.trim();
  if (sendButton.disabled || !prompt) return;

  sending = true;
  renderControls();
  showResponse('pending', 'Waiting for the model to respond…');
  try {
    const result = await request('/v1/chat/completions', {
      key: gatewayKey,
      body: { messages: [{ role: 'user', content: prompt }] },
    });
    showResponse('success', result.message.content || result.message.refusal || 'The model returned no text.', result);
    const tokens = result.usage.input_tokens + result.usage.output_tokens;
    const origin = providerName(result.provider);
    addActivity(prompt, '200', [origin, `${number.format(tokens)} tokens`, dollars(result.usage.estimated_cost_usd)].filter(Boolean).join(' · '));
  } catch (error) {
    showResponse('error', error.message);
    addActivity(prompt, error.httpStatus ? String(error.httpStatus) : 'Failed', error.message, true);
  } finally {
    await refreshUsage();
    sending = false;
    renderControls();
  }
});

checkHealth();
