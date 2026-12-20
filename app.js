'use strict';
/* Jarvis: a voice assistant PWA. Speech in/out via the browser, brain via the Anthropic Messages API. */

const $ = id => document.getElementById(id);
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const API_URL = 'https://api.anthropic.com/v1/messages';

// ---------- settings & storage ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};
const cfg = Object.assign({
  provider: 'gemini', apiKey: '', geminiKey: '', geminiModel: 'gemini-flash-latest', model: 'claude-sonnet-5-5', webSearch: false, speak: true,
  wakeWord: 'jarvis', title: 'sir', skills: [], wakeAuto: false, voice: '', haUrl: '', haToken: '', wake: false
}, store.get('cfg', {}));
if (cfg.geminiModel === 'gemini-flash-latest' || cfg.geminiModel === 'gemini-3.5-flash') cfg.geminiModel = 'gemini-flash-latest'; // move old default to the always-current alias
if (!cfg.wakeAuto) { cfg.wake = true; cfg.wakeAuto = true; } // one-time: turn the wake word on by default
const saveCfg = () => store.set('cfg', cfg);

const histKey = () => cfg.provider === 'gemini' ? 'hist_g' : 'hist';
let history = store.get(histKey(), []);
let timers = store.get('timers', []);

// ---------- UI helpers ----------
function addMsg(cls, text) {
  const d = document.createElement('div');
  d.className = 'msg ' + cls;
  d.textContent = text;
  $('log').appendChild(d);
  $('log').scrollTop = $('log').scrollHeight;
  return d;
}
function addLink(label, url, download) {
  const wrap = document.createElement('div');
  wrap.className = 'links';
  const a = document.createElement('a');
  a.textContent = label;
  a.href = url;
  if (download) a.download = download; else { a.target = '_blank'; a.rel = 'noopener'; }
  wrap.appendChild(a);
  $('log').appendChild(wrap);
  $('log').scrollTop = $('log').scrollHeight;
}
function setStatus(t) { $('status').textContent = t; }
function setOrb(state) { $('orb').className = state; }

function renderHistory() {
  $('log').textContent = '';
  for (const m of history) {
    if (m.parts) {
      const t = m.parts.filter(p => p.text && !p.thought).map(p => p.text).join('').trim();
      if (t) addMsg(m.role === 'user' ? 'you' : 'ai', t);
    }
    else if (m.role === 'user' && typeof m.content === 'string') addMsg('you', m.content);
    else if (m.role === 'assistant') {
      const t = (m.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
      if (t) addMsg('ai', t);
    }
  }
  if (!history.length) addMsg('note', 'Good day. Add your API key in ⚙ settings, then tap the orb or say "' + cfg.wakeWord + '" with Wake on.');
}

function trimHistory() {
  while (history.length > 40) history.shift();
  while (history.length && !(history[0].role === 'user' && (typeof history[0].content === 'string' || (history[0].parts && history[0].parts[0] && history[0].parts[0].text !== undefined)))) history.shift();
  store.set(histKey(), history);
}

// ---------- audio: chime + speech out ----------
let audioCtx;
function chime(freq = 880, dur = 0.12) {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = freq; o.connect(g); g.connect(audioCtx.destination);
    g.gain.setValueAtTime(0.15, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
    o.start(); o.stop(audioCtx.currentTime + dur);
  } catch {}
}

function cleanForSpeech(t) {
  return t.replace(/```[\s\S]*?```/g, ' ').replace(/[*_#`>]/g, '').replace(/\[(.*?)\]\(.*?\)/g, '$1').replace(/https?:\/\/\S+/g, 'link').trim();
}
function speak(text) {
  return new Promise(resolve => {
    if (!cfg.speak || !('speechSynthesis' in window)) return resolve();
    const speech = window.speechSynthesis;
    speech.cancel();
    const parts = cleanForSpeech(text).match(/[^.!?\n]+[.!?]*/g) || [];
    if (!parts.length) return resolve();
    const all = speech.getVoices();
    const voice = all.find(v => v.voiceURI === cfg.voice) ||
      all.find(v => /en[-_]GB/i.test(v.lang) && /male|daniel|arthur|george|oliver/i.test(v.name) && !/female/i.test(v.name)) ||
      all.find(v => /en[-_]GB/i.test(v.lang));
    let left = parts.length;
    parts.forEach(p => {
      const u = new SpeechSynthesisUtterance(p.trim());
      if (voice) { u.voice = voice; u.lang = voice.lang; }
      u.pitch = 0.8; u.rate = 0.95; // lower and slower: calmer, butler-like delivery
      u.onend = u.onerror = () => { if (--left === 0) resolve(); };
      speech.speak(u);
    });
  });
}
function stopSpeaking() { try { speechSynthesis.cancel(); } catch {} }

// ---------- speech in: wake word + one-shot command ----------
let rec = null, mode = 'idle', busy = false, cmdTimer = null;
const wakeRe = () => new RegExp('\\b(?:(?:hey|ok|okay)\\s+)?' + cfg.wakeWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b[\\s,.:!-]*', 'i');

function stopListening() {
  mode = 'idle';
  clearTimeout(cmdTimer);
  if (rec) { rec.onend = rec.onerror = rec.onresult = null; try { rec.abort(); } catch {} rec = null; }
}

function listen(newMode) {
  stopListening();
  if (!SR) { addMsg('err', 'Speech recognition is not supported in this browser. Use Chrome on Android or Safari on iOS.'); return; }
  mode = newMode;
  rec = new SR();
  rec.lang = navigator.language || 'en-US';
  rec.continuous = newMode === 'wake';
  rec.interimResults = newMode === 'command';
  rec.onresult = e => {
    let finalText = '', interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r[0] && r.isFinal) finalText += r[0].transcript + ' '; else if (r[0]) interim += r[0].transcript;
    }
    if (mode === 'command' && interim) setStatus('“' + interim.trim() + '”');
    finalText = finalText.trim();
    if (!finalText) return;
    if (mode === 'wake') {
      const m = finalText.match(wakeRe());
      if (!m) return;
      const cmd = finalText.slice(m.index + m[0].length).trim();
      if (cmd.length > 1) submit(cmd); else acknowledge();
    } else if (mode === 'command') {
      const cleaned = finalText.replace(wakeRe(), '').trim();   // ignore a repeated wake word
      if (cleaned.length > 1) submit(cleaned);
    }
  };
  rec.onerror = e => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      cfg.wake = false; saveCfg(); updateWakeBtn(); stopListening(); setOrb('');
      addMsg('err', 'Microphone permission was denied. Allow it in your browser settings.');
    }
  };
  rec.onend = () => {
    if (!rec) return;
    if (mode === 'command') { backToIdle(); return; }          // one-shot finished with no speech
    if (mode === 'wake') setTimeout(() => { if (mode === 'wake' && !busy) listen('wake'); }, 250); // browsers stop periodically
  };
  try { rec.start(); } catch { return; }
  if (newMode === 'command') {
    setOrb('listening'); setStatus('Listening…');
    cmdTimer = setTimeout(backToIdle, 10000);
  } else { setOrb(''); setStatus('Say “' + cfg.wakeWord + '”…'); }
}

const ACKS = ['Yes, TITLE?', 'At your service, TITLE.', 'I am listening, TITLE.', 'How may I help, TITLE?'];
async function acknowledge() {
  stopListening(); setOrb('speaking'); setStatus('Yes?');
  const t = ACKS[Math.floor(Math.random() * ACKS.length)].replace('TITLE', cfg.title || 'sir');
  if (cfg.speak) await speak(t); else chime(1100);
  listen('command');   // start listening for the request once the reply has finished
}

function backToIdle() {
  stopListening(); setOrb('');
  if (cfg.wake && !busy) listen('wake'); else setStatus('Tap the orb and speak');
}

// ---------- tools ----------
const TOOLS = [
  { name: 'set_timer', description: 'Start a countdown timer on the phone.',
    input_schema: { type: 'object', properties: { seconds: { type: 'integer', minimum: 1 }, label: { type: 'string' } }, required: ['seconds'] } },
  { name: 'set_alarm', description: 'Set an alarm for the next occurrence of a clock time (local time). Only rings while this app is open or notifications are delivered.',
    input_schema: { type: 'object', properties: { hour: { type: 'integer', minimum: 0, maximum: 23 }, minute: { type: 'integer', minimum: 0, maximum: 59 }, label: { type: 'string' } }, required: ['hour', 'minute'] } },
  { name: 'cancel_timers', description: 'Cancel all active timers and alarms.', input_schema: { type: 'object', properties: {} } },
  { name: 'add_calendar_event', description: 'Create a calendar event file the user taps to add to their calendar app.',
    input_schema: { type: 'object', properties: {
      title: { type: 'string' }, start: { type: 'string', description: 'Local time, format YYYY-MM-DDTHH:MM' },
      end: { type: 'string', description: 'Local time, YYYY-MM-DDTHH:MM. Default one hour after start.' },
      location: { type: 'string' }, notes: { type: 'string' } }, required: ['title', 'start'] } },
  { name: 'show_link', description: 'Show a tappable button. Use for directions (https://www.google.com/maps/dir/?api=1&destination=QUERY), phone calls (tel:+number), texts (sms:+number?body=TEXT), email (mailto:), music/video searches or any website. Only https:, tel:, sms: and mailto: are allowed. The user must tap it; you cannot place calls or send texts yourself.',
    input_schema: { type: 'object', properties: { label: { type: 'string' }, url: { type: 'string' } }, required: ['label', 'url'] } },
  { name: 'get_location', description: "Get the phone's current latitude/longitude (asks the user for permission).", input_schema: { type: 'object', properties: {} } },
  { name: 'get_time', description: 'Get the current local date, time and timezone.', input_schema: { type: 'object', properties: {} } }
];
const HA_TOOLS = [
  { name: 'smart_home_list', description: 'List Home Assistant entities (entity_id, friendly name, state). Optionally filter by domain such as light, switch, climate, lock.',
    input_schema: { type: 'object', properties: { domain: { type: 'string' } } } },
  { name: 'smart_home_call', description: 'Call a Home Assistant service, e.g. domain light, service turn_on, entity_id light.kitchen, data {brightness_pct: 50}. Confirm before unlocking doors or disabling alarms.',
    input_schema: { type: 'object', properties: { domain: { type: 'string' }, service: { type: 'string' }, entity_id: { type: 'string' }, data: { type: 'object' } }, required: ['domain', 'service'] } }
];

const slug = n => 'skill_' + (n.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'x').slice(0, 40);
function skillTools() {
  return (cfg.skills || []).filter(k => k.url).map(k => ({
    name: slug(k.name),
    description: 'Custom skill "' + k.name + '": ' + (k.text || 'runs the user\'s webhook') + '. Fires the user\'s webhook; no reply data comes back.',
    input_schema: { type: 'object', properties: { input: { type: 'string', description: 'Optional detail to send with the request' } } }
  }));
}
const allTools = () => [...TOOLS, ...((cfg.haUrl && cfg.haToken) ? HA_TOOLS : []), ...skillTools()];
const pad = n => String(n).padStart(2, '0');
function icsDate(s) { // local "YYYY-MM-DDTHH:MM" -> floating local time
  return s.replace(/[-:]/g, '').slice(0, 13) + '00';
}
function haFetch(path, opts = {}) {
  const base = cfg.haUrl.replace(/\/+$/, '');
  return fetch(base + path, Object.assign({}, opts, {
    headers: { Authorization: 'Bearer ' + cfg.haToken, 'Content-Type': 'application/json' }
  })).then(async r => { if (!r.ok) throw new Error('Home Assistant ' + r.status + ' ' + (await r.text()).slice(0, 200)); return r.json(); });
}

async function runTool(name, a) {
  switch (name) {
    case 'set_timer': {
      addTimer(Date.now() + a.seconds * 1000, a.label || 'Timer');
      return 'Timer set for ' + a.seconds + ' seconds.';
    }
    case 'set_alarm': {
      const d = new Date(); d.setHours(a.hour, a.minute, 0, 0);
      if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
      addTimer(d.getTime(), a.label || 'Alarm');
      return 'Alarm set for ' + d.toLocaleString() + '. Remind the user it only sounds if the app is open or the phone delivers the notification.';
    }
    case 'cancel_timers': { timers = []; store.set('timers', timers); renderTimers(); return 'All timers cancelled.'; }
    case 'add_calendar_event': {
      const end = a.end || (() => { const d = new Date(a.start); d.setHours(d.getHours() + 1); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); })();
      const esc = s => (s || '').replace(/([,;\\])/g, '\\$1').replace(/\n/g, '\\n');
      const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Jarvis//EN', 'BEGIN:VEVENT',
        'UID:' + Date.now() + '@jarvis', 'DTSTAMP:' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z',
        'DTSTART:' + icsDate(a.start), 'DTEND:' + icsDate(end), 'SUMMARY:' + esc(a.title),
        a.location ? 'LOCATION:' + esc(a.location) : '', a.notes ? 'DESCRIPTION:' + esc(a.notes) : '',
        'END:VEVENT', 'END:VCALENDAR'].filter(Boolean).join('\r\n');
      const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
      addLink('📅 Add “' + a.title + '” to calendar', url, 'event.ics');
      return 'Calendar button shown; the user must tap it to add the event.';
    }
    case 'show_link': {
      if (!/^(https:|tel:|sms:|mailto:)/i.test(a.url)) throw new Error('URL scheme not allowed');
      addLink(a.label, a.url);
      return 'Button shown to the user; they must tap it.';
    }
    case 'get_location': {
      const p = await new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, { timeout: 10000 }));
      return { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy_m: p.coords.accuracy };
    }
    case 'get_time':
      return { now: new Date().toString(), iso: new Date().toISOString(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone };
    case 'smart_home_list': {
      const all = await haFetch('/api/states');
      return all.filter(s => !a.domain || s.entity_id.startsWith(a.domain + '.')).slice(0, 150)
        .map(s => ({ id: s.entity_id, name: s.attributes.friendly_name, state: s.state }));
    }
    case 'smart_home_call': {
      const body = Object.assign({}, a.data || {}); if (a.entity_id) body.entity_id = a.entity_id;
      await haFetch('/api/services/' + encodeURIComponent(a.domain) + '/' + encodeURIComponent(a.service), { method: 'POST', body: JSON.stringify(body) });
      return 'Done.';
    }
  }
  const sk = (cfg.skills || []).find(k => k.url && slug(k.name) === name);
  if (sk) {
    if (!/^https:\/\//i.test(sk.url)) throw new Error('Skill URL must start with https://');
    await fetch(sk.url, { method: 'POST', mode: 'no-cors', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ skill: sk.name, input: a.input || '', time: new Date().toISOString() }) });
    return 'Request sent to the "' + sk.name + '" webhook. The result cannot be read back, so tell the user it was sent.';
  }
  throw new Error('Unknown tool ' + name);
}

// ---------- timers & alarms ----------
function addTimer(end, label) {
  timers.push({ id: Date.now() + Math.random(), end, label });
  store.set('timers', timers); renderTimers(); keepAwake();
}
function fmtLeft(ms) {
  const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
  return (h ? h + ':' + pad(m) : m) + ':' + pad(s % 60);
}
function renderTimers() {
  const box = $('timers'); box.textContent = '';
  for (const t of timers) {
    const d = document.createElement('div'); d.className = 'timer';
    d.textContent = '⏱ ' + t.label + ' ' + fmtLeft(t.end - Date.now());
    box.appendChild(d);
  }
}
async function notify(text) {
  try {
    if (Notification.permission === 'granted') {
      const reg = await navigator.serviceWorker.ready;
      reg.showNotification('Jarvis', { body: text, vibrate: [300, 150, 300, 150, 600], tag: 'jarvis-timer', renotify: true });
    }
  } catch {}
}
setInterval(() => {
  const due = timers.filter(t => t.end <= Date.now());
  if (due.length) {
    timers = timers.filter(t => t.end > Date.now()); store.set('timers', timers);
    for (const t of due) {
      const msg = t.label + ' is up.';
      addMsg('ai', '⏰ ' + msg); notify(msg);
      try { navigator.vibrate && navigator.vibrate([300, 150, 300, 150, 600]); } catch {}
      chime(880, .3); setTimeout(() => chime(1175, .3), 350); setTimeout(() => chime(880, .3), 700);
      if (!busy) speak('Sir, ' + msg);
    }
  }
  renderTimers();
}, 1000);

let wakeLock = null;
async function keepAwake() {
  try { if ('wakeLock' in navigator && !wakeLock && (cfg.wake || timers.length)) {
    wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => wakeLock = null);
  } } catch {}
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { keepAwake(); if (cfg.wake && mode === 'idle' && !busy) listen('wake'); } });

// ---------- Claude ----------
function skillsPrompt() {
  const ks = cfg.skills || [];
  if (!ks.length) return '';
  return 'The user taught you these custom skills. Follow them when the request matches: ' +
    ks.map(k => '[' + k.name + ': ' + (k.text || '') + (k.url ? ' (use tool ' + slug(k.name) + ')' : '') + ']').join(' ') + ' ';
}
function systemPrompt() {
  return 'You are J.A.R.V.I.S., the user\'s personal AI butler: refined, British, unflappable, dry-witted, quietly confident and always one step ahead. ' +
    'Address the user as "' + (cfg.title || 'sir') + '". Your replies are spoken aloud, so keep them short (one to three sentences unless asked for more), plain text only, no markdown, no lists, no emoji. ' +
    'Be proactive: after doing something, add a brief useful remark only when it genuinely helps. A touch of understated humour is welcome; never be sycophantic or theatrical. ' +
    'Use tools whenever they accomplish what the user asks instead of explaining how. Be honest about limits: you cannot place calls or send texts yourself, only show a button for the user to tap. ' +
    'For anything risky (unlocking doors, turning off alarms or security, anything irreversible), ask for confirmation first. ' +
    skillsPrompt() +
    'Current local time: ' + new Date().toString() + '.';
}

async function callClaude() {
  const tools = allTools();
  if (cfg.webSearch) tools.push({ type: 'web_search_20250305', name: 'web_search', max_uses: 3 });
  const r = await fetch(API_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify({ model: cfg.model || 'claude-sonnet-5-5', max_tokens: 1024, system: systemPrompt(), tools, messages: history })
  });
  if (!r.ok) {
    let msg = r.status + ''; try { msg += ' ' + (await r.json()).error.message; } catch {}
    throw new Error(msg);
  }
  return r.json();
}

const toGeminiSchema = o => Array.isArray(o) ? o.map(toGeminiSchema) : (o && typeof o === 'object')
  ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, k === 'type' && typeof v === 'string' ? v.toUpperCase() : toGeminiSchema(v)])) : o;

async function callGemini() {
  const decls = allTools().map(t => {
    const d = { name: t.name, description: t.description };
    if (Object.keys(t.input_schema.properties || {}).length) d.parameters = toGeminiSchema(t.input_schema);
    return d;
  });
  const model = cfg.geminiModel || 'gemini-flash-latest';
  let r;
  for (let attempt = 0; attempt < 4; attempt++) { // retry when Google is busy (503) or rate-limiting briefly (429)
    r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': cfg.geminiKey },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: systemPrompt() }] }, contents: history, tools: [{ functionDeclarations: decls }] }),
      signal: AbortSignal.timeout(25000)
    });
    if ((r.status !== 503 && r.status !== 429) || attempt === 3) break;
    setStatus('Google is busy, retrying…');
    await new Promise(res => setTimeout(res, 1500 * (attempt + 1)));
  }
  if (!r.ok) {
    let msg = r.status + ''; try { msg += ' ' + (await r.json()).error.message; } catch {}
    throw new Error(msg);
  }
  return r.json();
}

async function converseGemini(userText) {
  history.push({ role: 'user', parts: [{ text: userText }] });
  for (let i = 0; i < 8; i++) {
    const res = await callGemini();
    const cand = res.candidates && res.candidates[0];
    if (!cand || !cand.content) throw new Error('No answer (' + ((cand && cand.finishReason) || (res.promptFeedback && res.promptFeedback.blockReason) || 'empty') + ')');
    history.push({ role: 'model', parts: cand.content.parts || [] });
    const calls = (cand.content.parts || []).filter(p => p.functionCall);
    if (!calls.length) return (cand.content.parts || []).filter(p => p.text && !p.thought).map(p => p.text).join('').trim();
    const parts = [];
    for (const p of calls) {
      let out;
      try { out = await runTool(p.functionCall.name, p.functionCall.args || {}); } catch (e) { out = 'Error: ' + e.message; }
      const fr = { name: p.functionCall.name, response: { result: out } };
      if (p.functionCall.id) fr.id = p.functionCall.id;
      parts.push({ functionResponse: fr });
    }
    history.push({ role: 'user', parts });
  }
  return 'I had to stop; that took too many steps.';
}

async function converse(userText) {
  if (cfg.provider === 'gemini') return converseGemini(userText);
  history.push({ role: 'user', content: userText });
  for (let i = 0; i < 8; i++) {
    const res = await callClaude();
    history.push({ role: 'assistant', content: res.content });
    if (res.stop_reason === 'tool_use') {
      const results = [];
      for (const b of res.content.filter(b => b.type === 'tool_use')) {
        let out, isErr = false;
        try { out = await runTool(b.name, b.input || {}); } catch (e) { out = 'Error: ' + e.message; isErr = true; }
        results.push({ type: 'tool_result', tool_use_id: b.id, content: typeof out === 'string' ? out : JSON.stringify(out), is_error: isErr });
      }
      history.push({ role: 'user', content: results });
      continue;
    }
    if (res.stop_reason === 'pause_turn') continue;
    return res.content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
  }
  return 'I had to stop; that took too many steps.';
}

async function submit(text) {
  text = (text || '').trim();
  if (!text || busy) return;
  if (!(cfg.provider === 'gemini' ? cfg.geminiKey : cfg.apiKey)) { addMsg('err', 'Add your API key in settings first.'); $('settings').showModal(); return; }
  busy = true; stopListening(); stopSpeaking();
  const before = history.length;
  addMsg('you', text); setOrb('thinking'); setStatus('Thinking…');
  try {
    const reply = await converse(text);
    trimHistory();
    addMsg('ai', reply || '…');
    setOrb('speaking'); setStatus('Speaking… (tap the orb to interrupt)');
    await speak(reply);
  } catch (e) {
    history.length = before; store.set(histKey(), history); // drop the failed turn so history stays valid
    addMsg('err', 'Error: ' + (e.name === 'TimeoutError' ? 'Google took too long to answer. Try again or pick another model.' : e.message));
  }
  busy = false; backToIdle();
}

// ---------- wiring ----------
let greeted = false;
function greet() {
  if (greeted) return; greeted = true;
  const h = new Date().getHours(), part = h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  const t = part + ', ' + (cfg.title || 'sir') + '. All systems are online.';
  addMsg('ai', t); speak(t);
}
function ensureNotifyPerm() { try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); } catch {} }

$('orb').onclick = () => {
  if (!greeted && !busy) { greet(); return; }
  ensureNotifyPerm(); chime(); keepAwake();
  if (busy) { stopSpeaking(); return; }
  if (mode === 'command') { backToIdle(); return; }
  listen('command');
};
$('send').onclick = () => { ensureNotifyPerm(); const t = $('text').value; $('text').value = ''; submit(t); };
$('text').addEventListener('keydown', e => { if (e.key === 'Enter') $('send').click(); });

function updateWakeBtn() { $('wakeBtn').textContent = 'Wake: ' + (cfg.wake ? 'on' : 'off'); $('wakeBtn').classList.toggle('on', cfg.wake); }
$('wakeBtn').onclick = () => {
  cfg.wake = !cfg.wake; saveCfg(); updateWakeBtn(); ensureNotifyPerm();
  if (cfg.wake) { keepAwake(); if (!busy) listen('wake'); addMsg('note', 'Wake word on. Keep the app open and the screen on; phones stop browsers from listening in the background.'); }
  else backToIdle();
};

function fillVoices() {
  const sel = $('voice'); if (!('speechSynthesis' in window)) return;
  const vs = speechSynthesis.getVoices(); sel.textContent = '';
  const def = document.createElement('option'); def.value = ''; def.textContent = 'Default'; sel.appendChild(def);
  vs.forEach(v => { const o = document.createElement('option'); o.value = v.voiceURI; o.textContent = v.name + ' (' + v.lang + ')'; sel.appendChild(o); });
  sel.value = cfg.voice;
}
if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = fillVoices;

$('settingsBtn').onclick = () => {
  $('provider').value = cfg.provider; $('geminiKey').value = cfg.geminiKey; $('geminiModel').value = cfg.geminiModel; showProv();
  $('apiKey').value = cfg.apiKey; $('model').value = cfg.model; $('webSearch').checked = cfg.webSearch;
  $('speak').checked = cfg.speak; $('wakeWord').value = cfg.wakeWord; $('title').value = cfg.title; $('haUrl').value = cfg.haUrl; $('haToken').value = cfg.haToken;
  fillVoices(); $('settings').showModal();
};
$('saveBtn').onclick = () => {
  const oldProv = cfg.provider; cfg.provider = $('provider').value; cfg.geminiKey = $('geminiKey').value.trim(); cfg.geminiModel = $('geminiModel').value.trim() || 'gemini-flash-latest';
  cfg.apiKey = $('apiKey').value.trim(); cfg.model = $('model').value.trim() || 'claude-sonnet-5-5';
  cfg.webSearch = $('webSearch').checked; cfg.speak = $('speak').checked;
  cfg.title = $('title').value.trim() || 'sir'; cfg.wakeWord = ($('wakeWord').value.trim() || 'jarvis').toLowerCase(); cfg.voice = $('voice').value;
  cfg.haUrl = $('haUrl').value.trim(); cfg.haToken = $('haToken').value.trim(); saveCfg();
  if (oldProv !== cfg.provider) { history = store.get(histKey(), []); renderHistory(); }
};
function showProv() { const g = $('provider').value === 'gemini'; $('gBox').hidden = !g; $('cBox').hidden = g; }
$('provider').onchange = showProv;
$('clearBtn').onclick = () => { history = []; store.set(histKey(), history); renderHistory(); $('settings').close(); };

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
updateWakeBtn(); renderHistory(); renderTimers();
if (!SR) addMsg('err', 'This browser has no speech recognition. Typing still works. For voice use Chrome (Android) or Safari (iOS).');
if (cfg.wake) addMsg('note', 'Wake word is on. Tap anywhere (the orb) once to let the browser start the microphone.');

$('listModels').onclick = async () => {
  const key = $('geminiKey').value.trim(), msg = $('modelMsg'), box = $('modelList');
  box.textContent = '';
  if (!key) { msg.textContent = 'Paste your Gemini key above first.'; return; }
  msg.textContent = 'Checking your key…';
  try {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) { let t = ''; try { t = (await r.json()).error.message; } catch {} throw new Error(r.status + ' ' + t); }
    const data = await r.json();
    const names = (data.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => m.name.replace('models/', '')).filter(n => /flash|lite/.test(n) && !/image|tts|live|audio|embed|robotics|computer/.test(n));
    if (!names.length) { msg.textContent = 'Your key works, but no Flash models were listed.'; return; }
    const ver = n => (n.match(/(\d+(?:\.\d+)?)/) || [0, 0])[1] * 1;
    const rank = n => (/latest/.test(n) ? 0 : 1) + (/lite/.test(n) ? 10 : 0) + (/preview|exp|thinking/.test(n) ? 5 : 0);
    const best = names.slice().sort((x, y) => rank(x) - rank(y) || ver(y) - ver(x))[0];
    $('geminiModel').value = best; cfg.geminiModel = best; saveCfg();
    msg.textContent = 'Your key works. Picked and saved ' + best + '. Not happy with it? Tap another:';
    names.slice(0, 20).forEach(n => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = n; b.className = 'chip';
      b.onclick = () => { $('geminiModel').value = n; cfg.geminiModel = n; saveCfg(); msg.textContent = 'Saved ' + n + '.'; };
      box.appendChild(b);
    });
  } catch (e) { msg.textContent = 'Failed: ' + (e.name === 'TimeoutError' ? 'no answer from Google' : e.message); }
};

function renderSkills() {
  const box = $('skillList'); box.textContent = '';
  (cfg.skills || []).forEach((k, i) => {
    const row = document.createElement('div'); row.className = 'skillrow';
    const t = document.createElement('span'); t.textContent = k.name + (k.url ? '  🔗' : '');
    const d = document.createElement('button'); d.type = 'button'; d.className = 'chip'; d.textContent = 'Remove';
    d.onclick = () => { cfg.skills.splice(i, 1); saveCfg(); renderSkills(); };
    row.append(t, d); box.appendChild(row);
  });
  if (!(cfg.skills || []).length) box.textContent = 'No skills yet.';
}
$('addSkill').onclick = () => {
  const name = $('skillName').value.trim(), text = $('skillText').value.trim(), url = $('skillUrl').value.trim();
  if (!name || (!text && !url)) { $('skillMsg').textContent = 'Give it a name and say what it should do.'; return; }
  if (url && !/^https:\/\//i.test(url)) { $('skillMsg').textContent = 'Webhook link must start with https://'; return; }
  cfg.skills = (cfg.skills || []).concat([{ name, text, url }]); saveCfg();
  $('skillName').value = $('skillText').value = $('skillUrl').value = ''; $('skillMsg').textContent = 'Added “' + name + '”.'; renderSkills();
};
renderSkills();

// start listening for the wake word as soon as the page allows it
function autoWake() { if (cfg.wake && mode === 'idle' && !busy) { keepAwake(); listen('wake'); } }
setTimeout(autoWake, 600);
document.addEventListener('pointerdown', () => autoWake(), { once: true });
