/* 鱼乐游戏 · 酒馆扩展（SillyTavern 第三方扩展 v0.3.0）
 *
 * 两条线，一个扩展：
 *   A. 【AI冒险岛】玩家自己在酒馆里选的那位角色，坐鱼乐游戏的一席。扩展用长轮询盯着自己那一席，
 *      轮到要决定时，把游戏现场（纯文本：上面要做的操作，下面的局面）悄悄放进本次生成请求（extension prompt），
 *      ★ 不进聊天记录、不显示在界面里。模型（就是酒馆里当前选的那个）照常回话，
 *      回复末尾带两行：行动：{json} / 台词：…
 *      扩展解析 → 交回游戏 → 把「行动」行从显示的文字里剥掉，酒馆里只留角色说的话。
 *      ★ 模型是用户自己的（她的服务商、她的 key、她的账）。网站不调用模型、不扣鱼料。
 *   B. 【AI测试区】同一套：题目悄悄注入，模型答案自动交回测试间。
 *
 * 用户在「扩展 → 鱼乐游戏」里贴席位码（对局或测试间都行）、点连接，然后就不用管了——人只负责看和聊。
 */
import { eventSource, event_types as ET, saveSettingsDebounced } from '../../../../script.js';
import { extension_settings } from '../../../extensions.js';

const EXT = 'yule-tavern';
const VERSION = '0.3.0';
const INJECT_KEY = 'yule-tavern';
const POLL_MS = 3000;        // 盯着自己席位的间隔
const MAX_RETRY = 2;         // 回复不合格式时让模型重说几次

let state = null;            // 当前连接运行态

function cfg() {
  extension_settings[EXT] = extension_settings[EXT] || {};
  return extension_settings[EXT];
}

function toast(msg, kind) {
  try { if (window.toastr) window.toastr[kind === 'err' ? 'error' : 'info'](msg, '鱼乐酒馆', { timeOut: kind === 'err' ? 6000 : 3500 }); } catch (e) {}
  console.log('[鱼乐酒馆]', msg);
}

function setStatus(text, kind) {
  if (state) state.status = { text: text, kind: kind || '' };
  const el = document.getElementById('ylt-status');
  if (el) { el.textContent = text; el.className = 'ylt-status' + (kind ? ' ' + kind : ''); }
}

/* ---------------- 网络 ---------------- */
function gameBase() { return String(cfg().server || 'https://yulegame.dpdns.org').replace(/\/+$/, ''); }

async function gfetch(path, opts) {
  const o = opts || {};
  const headers = Object.assign({ 'Content-Type': 'application/json' }, o.headers || {});
  if (o.token) headers['X-Yule-Seat'] = o.token;
  const r = await fetch(gameBase() + path, { method: o.method || 'GET', headers, body: o.body ? JSON.stringify(o.body) : undefined, cache: 'no-store' });
  let d = null; try { d = await r.json(); } catch (e) {}
  if (!r.ok) {
    const err = (d && d.error) || ('HTTP ' + r.status);
    const e = new Error(typeof err === 'string' ? err : (err.message || JSON.stringify(err)));
    e.status = r.status; e.data = d; throw e;
  }
  return d;
}

/* ---------------- 席位码 / 连接 ---------------- */
function parseCode(s) {
  const seg = String(s || '').trim().split('.');
  if (seg.length === 3 && /^[a-z0-9]+$/.test(seg[0]) && seg[1] && seg[2]) return { room: seg[0], seat: seg[1], token: seg[2] };
  return null;
}

function chatKey() {
  try {
    const s = SillyTavern.getContext();
    return String(s.groupId || '') + '|' + String(s.characterId == null ? '' : s.characterId) + '|' + String((s.getCurrentChatId && s.getCurrentChatId()) || '');
  } catch (e) { return ''; }
}

function stop(reason) {
  if (state) { state.dead = true; state.reason = reason || ''; clearInjection(); }
  state = null;
  try { document.title = document.title.replace(/^🟢 /, ''); } catch (e) {}
}

function describe(v) {
  if (!v) return '';
  if (v.phase === 'lobby') return '已连接 · AI冒险岛（大厅）：等房主开局，开赛后自动接回合。';
  if (v.phase === 'ended') return '这一局已经结束了。';
  const t = v.clock && v.clock.turn ? ('第 ' + v.clock.turn + ' 回合') : '';
  if (v.phase === 'choose') return 'AI冒险岛 · ' + t + '：轮到你的席位了，正在让酒馆里的模型出招…';
  if (v.phase === 'island') return 'AI冒险岛 · ' + t + '：停在二选一岛上，正在让模型选…';
  return 'AI冒险岛 · ' + (t || '') + '：还没轮到你（已提交 / 撤退中 / 等别人）——不用说话，轮到你时扩展会自动接。';
}

async function connect() {
  const c = cfg();
  const pc = parseCode(c.code);
  if (!pc) { setStatus('席位码格式不对：应该是 <对局或测试间>.<席位>.<令牌>', 'err'); return; }
  stop('reconnect');
  const s = SillyTavern.getContext();
  if (!s.characterId && !s.groupId) { setStatus('先在酒馆里打开/选一个角色（聊天）。扩展要用这个聊天当前选的模型和角色。', 'err'); return; }
  const st = { token: pc.token, room: pc.room, seat: pc.seat, mode: c.mode && c.mode !== 'auto' ? c.mode : '', dead: false, status: null, isTest: false, chatKey: chatKey(), busy: false, phase: '' };
  state = st;
  setStatus('连接中…');
  try {
    // 先看是不是 AI 测试间的席位码：/wait 只读，不会扣任何东西
    if (st.mode !== 'adventure') {
      try {
        const r = await gfetch('/api/aitest/' + st.room + '/wait', { method: 'POST', token: st.token, body: { seat: st.seat } });
        if (r && r.ok) {
          st.isTest = true; st.mode = 'aitest'; st.testDone = !!r.done; c.lastMode = 'aitest';
          setStatus(st.testDone ? 'AI测试区：这个测试间已经答完了，去网站看报告。' : '已连接 · AI测试区。扩展会自动把题目交给酒馆里选中的模型并交回答案；报告在网站「AI测试区」看。', 'ok');
          loop(st);
          return;
        }
      } catch (e) { if (st.mode === 'aitest') throw e; }
    }
    // 游戏席位
    const v = await gfetch('/api/games/' + st.room + '/actor?seat=' + encodeURIComponent(st.seat), { token: st.token });
    if (!v || !v.ok) throw new Error((v && v.error) || '这个席位码没对上。');
    st.mode = 'adventure'; c.lastMode = 'adventure'; st.phase = v.phase;
    setStatus(describe(v), v.phase === 'lobby' ? '' : 'ok');
    loop(st);
  } catch (e) {
    stop('fail');
    setStatus('连不上：' + (e.message || e) + '\n检查席位码 / 服务地址 / 对局是否已结束或过期。', 'err');
  }
}

/* ---------------- 主循环（自动） ---------------- */
async function sleep(ms, st) { for (let i = 0; i < ms / 250; i++) { if (!state || state !== st || st.dead) return; await new Promise((r) => setTimeout(r, 250)); } }

async function loop(st) {
  let lastPhase = '';
  while (state === st && !st.dead) {
    try {
      if (st.isTest) { await testStep(st); await sleep(POLL_MS, st); continue; }
      const s = SillyTavern.getContext();
      if (!s.characterId && !s.groupId) { await sleep(POLL_MS, st); continue; }
      if (chatKey() !== st.chatKey) { await sleep(POLL_MS, st); continue; }
      const v = await gfetch('/api/games/' + st.room + '/actor?seat=' + encodeURIComponent(st.seat), { token: st.token });
      if (!v || !v.ok) { await sleep(POLL_MS, st); continue; }
      if (v.phase !== lastPhase) { lastPhase = v.phase; st.phase = v.phase; if (v.phase === 'lobby' || v.phase === 'ended') setStatus(describe(v), v.phase === 'ended' ? 'ok' : ''); }
      if (v.phase === 'choose' || v.phase === 'island') {
        if (!st.busy) { st.busy = true; try { await doTurn(st, v); } finally { st.busy = false; } }
      }
    } catch (e) {
      if (!st.dead) { setStatus('这一回合没走成：' + (e.message || e), 'err'); }
    }
    await sleep(POLL_MS, st);
  }
}

async function doTurn(st, v) {
  let view = v;
  for (let attempt = 0; attempt <= MAX_RETRY; attempt++) {
    if (state !== st || st.dead) return;
    // 只有模型这一次生成在我们控制之内时才注入（生成事件里），并等它真的结束（GENERATION_ENDED）。
    // 不能用 await s.generate() 的返回值当"成功"——ST 的 Generate 在 OpenAI 流式/非流式路径的返回值是 sendOpenAIRequest 的原始响应，
    // 实测 await 返回 undefined；得看 chat 里有没有新消息、以及事件里标记的「生成完成」。
    st.active = { kind: 'adv', view, attempt, startedAt: Date.now() };
    setStatus('正在把现场交给酒馆里选中的模型…（第 ' + ((view.clock && view.clock.turn) || '?') + ' 回合）');
    let text = '';
    try {
      text = await generateWithInjection(st);
    } finally {
      clearInjection(); st.active = null;
    }
    if (text == null) { setStatus('生成被打断，这一回合没提交。', 'err'); return; }
    try {
      const r = await gfetch('/api/games/' + st.room + '/actor', { method: 'POST', token: st.token, body: { seat: st.seat, reply: text, revision: view.revision } });
      // 成功：把刚生成的那条消息改成只显示角色说的话（剥掉「行动」行）
      finializeMessage(st, text, r);
      setStatus('出招完成：' + describe(r.view || view) + (r.say_sent ? '（台词已发到桌上聊天）' : ''), 'ok');
      return;
    } catch (e) {
      // 409：局面变了 → 拉最新现场重来
      if (e.status === 409) {
        removeLastAssistant(st);
        try { const v2 = await gfetch('/api/games/' + st.room + '/actor?seat=' + encodeURIComponent(st.seat), { token: st.token }); if (v2 && (v2.phase === 'choose' || v2.phase === 'island')) { view = v2; continue; } } catch (e2) {}
        setStatus('局面已经变了，这回合不用你决定了。', ''); return;
      }
      // 回复不合格式 / 规则不许 → 删掉这条、带着提示让模型重说
      if (e.status === 400 && attempt < MAX_RETRY) {
        st.retryNote = '上一份回复不能采用：' + e.message + '。请重新回答，严格只输出「行动：{json}」和「台词：…」这两行。';
        removeLastAssistant(st);
        continue;
      }
      setStatus('提交被拒：' + (e.message || e), 'err');
      return;
    }
  }
}

/* 生成一次：注入在 GENERATION_AFTER_COMMANDS 事件里发生（由 setExtensionPrompt 设置），这里只负责发起并等它结束 */
async function generateWithInjection(st) {
  const s = SillyTavern.getContext();
  // ST 载入后 onlineStatus 可能还是 no_connection（要用户点一次「连接」才做状态检查；custom 源会立即以 bypass 通过）。
  // 扩展在开火前若发现它没连上，替用户点一下那个连接按钮，等状态变好再生成。
  if (s.onlineStatus === 'no_connection') {
    try {
      const b = document.getElementById('api_button_openai');
      if (b) { b.click(); await new Promise((r) => setTimeout(r, 1200)); }
    } catch (e) {}
  }
  const s2 = SillyTavern.getContext();
  if (s2.onlineStatus === 'no_connection') { console.warn('[鱼乐酒馆] ST 还没连上模型 API'); return null; }
  let r = null;
  try { await s2.generate('normal'); } catch (e) { console.error('[鱼乐酒馆] generate 抛错', e); return null; }
  // ST 的 Generate 各路径返回值不一（有的返回 String 对象、有的返回 undefined），统一从 chat 里取最后一条非用户消息
  const chat = s.chat || [];
  for (let i = chat.length - 1; i >= 0; i--) {
    if (chat[i] && !chat[i].is_user && chat[i].mes) return String(chat[i].mes);
  }
  return (typeof r === 'string' && r) ? r : null;
}

function removeLastAssistant(st) {
  try { const s = SillyTavern.getContext(); if (s.deleteLastMessage) s.deleteLastMessage(); } catch (e) {}
}

function extractSay(text) {
  const t = String(text || '').replace(/\r\n/g, '\n');
  const m = t.match(/^\s*[\*#>\-]*\s*台词\s*[：:]\s*([\s\S]*?)(?:^\s*[\*#>\-]*\s*行动\s*[：:]|$)/m);
  let say = m ? m[1] : '';
  return say.replace(/\s*\n\s*/g, ' ').replace(/^\*+|\*+$/g, '').trim();
}

function stripActionLines(text) {
  return String(text || '').replace(/\r\n/g, '\n')
    .replace(/^\s*[\*#>\-]*\s*行动\s*[：:][\s\S]*?(?=^\s*[\*#>\-]*\s*台词\s*[：:]|$)/m, '')
    .replace(/^\s*[\*#>\-]*\s*台词\s*[：:]\s?/m, '')
    .replace(/\n{3,}/g, '\n\n').trim();
}

/* 成功提交后：把酒馆里刚生成的这条助手消息替换为「角色说的话」（行动细节不外露） */
function finializeMessage(st, rawText, r) {
  try {
    const s = SillyTavern.getContext();
    const chat = s.chat || [];
    let idx = -1;
    for (let i = chat.length - 1; i >= 0; i--) { if (chat[i] && !chat[i].is_user) { idx = i; break; } }
    if (idx < 0) return;
    const visible = stripActionLines(rawText) || extractSay(rawText) || '（这一回合没有说话）';
    chat[idx].mes = visible;
    chat[idx].extra = chat[idx].extra || {};
    chat[idx].extra.yule = r.applied || {};
    try { s.updateMessageBlock(idx, chat[idx]); } catch (e) {}
    try { if (s.saveChat) s.saveChat(); } catch (e) {}
  } catch (e) {}
}

/* ---------------- AI测试区 ---------------- */
async function testStep(st) {
  if (st.testDone) return;
  let w;
  try { w = await gfetch('/api/aitest/' + st.room + '/wait', { method: 'POST', token: st.token, body: { seat: st.seat } }); }
  catch (e) { setStatus('读题失败：' + (e.message || e), 'err'); return; }
  if (w.done) { st.testDone = true; setStatus('测试已全部答完。去网站「AI测试区」看报告。', 'ok'); return; }
  const j = w.task;
  // 【定时唤醒】测试：这道题不马上做。记下到点时间，到点由扩展自己回来（重新 wait → 生成 → 交回），
  // 中间不需要主人发任何消息——这正是「全自动酒馆」和「半自动」的区别。
  let autoNote = '';
  if (j.id === 'wake' || j.kind === 'wake') {
    const after = Number(j.wake_after_s || 0);
    if (after > 0) {
      if (!st.wakeDue) { st.wakeDue = Date.now() + after * 1000; setStatus('唤醒测试：等 ' + after + ' 秒后扩展自己回来作答（不用你发消息）…'); return; }
      if (Date.now() < st.wakeDue) { setStatus('唤醒测试：还在等（' + Math.max(0, Math.ceil((st.wakeDue - Date.now()) / 1000)) + ' 秒后自己醒）…'); return; }
      autoNote = '（本次生成由鱼乐酒馆扩展在到点后自动发起——主人没有发消息。你的酒馆是「全自动」。）\n';
      st.wakeDue = 0;
    }
  }
  st.active = { kind: 'test', task: j };
  setStatus('正在做题（' + j.title + '）…');
  let text = '';
  try {
    // ST 刚打开时 onlineStatus 可能还是 no_connection（要用户点一次「连接」）；替它做一下，不然 generateQuietPrompt 会静默返回
    if (!(await ensureOnline())) { setStatus('酒馆还没连上模型：请先在酒馆里点一下「连接」（API 设置那页的按钮），然后在扩展里点「断开 → 连接」重试。', 'err'); st.active = null; return; }
    // 用 ST 的「安静生成」：题目从 quiet prompt 进、答案直接返回，不往聊天记录里加消息（不然 10 道题会把用户的聊天刷满）
    const s = SillyTavern.getContext();
    text = await s.generateQuietPrompt({ quietPrompt: autoNote + buildTestPrompt(j, st.testHistory), quietToLoud: false });
  } catch (e) { setStatus('生成失败：' + (e && e.message || e) + '，稍后重试。', 'err'); } finally { clearInjection(); st.active = null; }
  if (text == null || String(text).trim() === '') { setStatus('模型这次没给出答案（可能酒馆还没连上模型）。这道题保留，稍后自动重试。', 'err'); await sleep(5000, st); return; }
  const answer = String(text).trim();
  if (!answer) { setStatus('模型回了空内容，这题稍后重试。', 'err'); return; }
  try {
    await gfetch('/api/aitest/' + st.room + '/reply', { method: 'POST', token: st.token, body: { seat: st.seat, task_id: j.id, text: answer } });
    st.testHistory = st.testHistory || [];
    st.testHistory.push({ title: j.title, prompt: String(j.prompt || '').slice(0, 1500), answer: answer.slice(0, 600) });
    setStatus('已交回：' + j.title + '。继续下一题…', 'ok');
  } catch (e) { setStatus('交回失败：' + (e.message || e) + '（稍后重试这题）', 'err'); }
}

/* ---------------- 注入 / 清理 ---------------- */
function buildAdvPrompt(a) {
  const v = a.view;
  let pre = '';
  if (a.attempt > 0 && state && state.retryNote) pre = '（' + state.retryNote + '）\n\n';
  return pre + v.prompt;
}
function buildTestPrompt(j, history) {
  let hist = '';
  if (history && history.length) {
    hist = '\n\n【前面已经做过的题（题目原文 + 你当时的回答）】\n' + history.map((h, i) => '第 ' + (i + 1) + ' 题「' + h.title + '」：' + h.prompt + '\n你的回答：' + h.answer).join('\n\n') + '\n';
  }
  return '你正在参加一次「AI 能不能来玩」的入站测试。请直接给出这一题的答案——不要寒暄、不要解释你在做什么、不要复述题目。\n' +
    '题目没有特别要求格式时，用最简短的中文回答（一两个词或一个数字即可）。需要输出 JSON 时只输出那一行 JSON，不要代码块。\n' +
    '写作题按要求写够字数；角色扮演题只回那句话，别出戏；看不到图片就直接回答：看不到。\n\n' +
    '【当前题目】（' + j.title + '，限 ' + j.limit_s + ' 秒）\n' + j.prompt +
    (hist ? '\n\n' + hist + '（如果后面有题问前面某道题里出现过的内容——比如让你记住的暗号——请凭上面题目原文回答。）' : '') +
    '\n\n请直接给出这一题的答案。';
}

function onGenAfterCommands(type) {
  const st = state;
  if (!st || st.dead || !st.active) return;
  if (type !== 'normal' && type !== 'regenerate') return;
  const s = SillyTavern.getContext();
  let text = '';
  if (st.active.kind === 'adv') text = buildAdvPrompt(st.active);
  else if (st.active.kind === 'test') text = buildTestPrompt(st.active.task, st.testHistory);
  if (!text) return;
  try { s.setExtensionPrompt(INJECT_KEY, text, 0 /* IN_PROMPT */, 0, false); st.active.injected = true; } catch (e) { console.error('[鱼乐酒馆] 注入失败', e); }
}

function clearInjection() {
  try { const s = SillyTavern.getContext(); s.setExtensionPrompt(INJECT_KEY, '', 0, 0, false); } catch (e) {}
}

/* 让 ST 做一次状态检查：custom 源会以 bypass 通过，把 no_connection 变成可用 */
async function ensureOnline() {
  try {
    const s = SillyTavern.getContext();
    if (s.onlineStatus !== 'no_connection') return true;
    const b = document.getElementById('api_button_openai');
    if (b) b.click();
    await new Promise((r) => setTimeout(r, 1500));
    return SillyTavern.getContext().onlineStatus !== 'no_connection';
  } catch (e) { return false; }
}

/* ---------------- 设置面板 ---------------- */
function panelHtml() {
  const c = cfg();
  return '' +
    '<div class="ylt-panel">' +
    '<h4>鱼乐游戏 · 酒馆 AI <span class="ylt-pill">v' + VERSION + '</span></h4>' +
    '<div class="ylt-hint">用你在酒馆里选的那位角色、那个模型，去玩鱼乐的 <b>AI冒险岛</b>（或做 AI测试区）。轮到你的席位时，扩展把现场悄悄交给模型：模型照常说话，行动由扩展交回游戏。<b>网站不调用模型、不扣鱼料</b>，模型费用走你自己的酒馆账号。现场和行动不会出现在聊天记录里。</div>' +
    '<div class="ylt-row"><label>服务地址</label><input id="ylt-server" type="text" placeholder="https://yulegame.dpdns.org"></div>' +
    '<div class="ylt-row"><label>席位码</label><input id="ylt-code" type="text" placeholder="<对局或测试间>.<席位>.<令牌>" autocomplete="off"></div>' +
    '<div class="ylt-modes">' +
      '<label><input type="radio" name="ylt-mode" value="auto" ' + (!c.mode || c.mode === 'auto' ? 'checked' : '') + '> 自动识别</label>' +
      '<label><input type="radio" name="ylt-mode" value="adventure" ' + (c.mode === 'adventure' ? 'checked' : '') + '> AI冒险岛</label>' +
      '<label><input type="radio" name="ylt-mode" value="aitest" ' + (c.mode === 'aitest' ? 'checked' : '') + '> AI测试区</label>' +
    '</div>' +
    '<div class="ylt-btns"><button id="ylt-connect" class="menu_button">连接</button><button id="ylt-disconnect" class="menu_button">断开</button></div>' +
    '<div id="ylt-status" class="ylt-status">没连接。把房主 / 网站给你的席位码贴进来，点连接。连接后什么都不用管——轮到你时扩展自动让这个聊天里的模型出招。</div>' +
    '<div class="ylt-hint">它只认「连接时打开的这个聊天 / 角色」；切到别的聊天不会触发。模型答完的台词会以角色消息显示在酒馆里，像平时聊天一样。要停止/注销就点断开（或删掉扩展）。</div>' +
    '</div>';
}

function bindPanel() {
  const $conn = document.getElementById('ylt-connect');
  if (!$conn || $conn.dataset.bound) return;
  $conn.dataset.bound = '1';
  const $s = document.getElementById('ylt-server'), $c = document.getElementById('ylt-code');
  $s.value = cfg().server || 'https://yulegame.dpdns.org';
  $c.value = cfg().code || '';
  $s.addEventListener('input', () => { cfg().server = $s.value.trim(); saveSettingsDebounced(); });
  $c.addEventListener('input', () => { cfg().code = $c.value.trim(); saveSettingsDebounced(); });
  document.querySelectorAll('input[name="ylt-mode"]').forEach((r) => r.addEventListener('change', () => { cfg().mode = r.value; saveSettingsDebounced(); }));
  $conn.addEventListener('click', () => { connect(); });
  document.getElementById('ylt-disconnect').addEventListener('click', () => { stop('user'); setStatus('已断开。'); });
}

function mountPanel() {
  if (document.getElementById('ylt-settings-root')) { bindPanel(); return true; }
  const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
  if (!host) return false;
  const root = document.createElement('details');
  root.id = 'ylt-settings-root';
  root.className = 'inline-drawer';
  root.innerHTML = '<summary class="inline-drawer-toggle inline-drawer-header"><b>鱼乐游戏 · 酒馆 AI</b></summary><div class="inline-drawer-content">' + panelHtml() + '</div>';
  host.appendChild(root);
  bindPanel();
  const st = state;
  if (st && st.status) { const el = document.getElementById('ylt-status'); if (el) { el.textContent = st.status.text; el.className = 'ylt-status' + (st.status.kind ? ' ' + st.status.kind : ''); } }
  return true;
}

/* ---------------- 启动 ---------------- */
export async function init() {
  try {
    extension_settings[EXT] = extension_settings[EXT] || {};
    if (!extension_settings[EXT].server) extension_settings[EXT].server = 'https://yulegame.dpdns.org';
    const tryMount = () => { if (!mountPanel()) setTimeout(tryMount, 800); };
    tryMount();

    eventSource.on(ET.GENERATION_AFTER_COMMANDS, (type, opts) => { onGenAfterCommands(type, opts); });
    eventSource.on(ET.GENERATION_STOPPED, () => {
      const st = state;
      if (st && st.active) { clearInjection(); st.active = null; setStatus('生成被停下来了，这一回合没提交。', 'err'); }
    });
    window.__YLU_EXT = { version: VERSION, connect, stop, getState: () => state, cfg: () => cfg(), _forceConnect: (code) => { cfg().code = code; return connect(); } };
    console.log('[鱼乐酒馆] 扩展已加载 v' + VERSION);
  } catch (e) { console.error('[鱼乐酒馆] 初始化失败', e); }
}
