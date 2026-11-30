// D37.3 UI 全面作り直し。画面は「タイトル / キャラ選択 / 操作説明 / カウントダウン / HUD / 一時停止 / リザルト」。
// 文字は操作に必要な言葉だけ。DOM を作るだけで、ゲームの状態は main.js が持つ。

export const DRIVERS = [
  { id: 'croissant', name: 'クロワッサン', color: '#F4C152', icon: '🥐' },
  { id: 'macaron', name: 'マカロン', color: '#EE8DB3', icon: '🍬' },
  { id: 'baguette', name: 'バゲット', color: '#E9C98A', icon: '🥖' },
  { id: 'coffee', name: 'コーヒー', color: '#9DD3C0', icon: '☕' },
];
const RESULT_QUIPS = { 1: 'やったー！', 2: 'おしい！', 3: '次こそ！', 4: 'くやしい…' };

const ICONS = {
  gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19.4 13a7.6 7.6 0 0 0 0-2l2-1.6a.5.5 0 0 0 .1-.6l-1.9-3.3a.5.5 0 0 0-.6-.2l-2.4 1a7.4 7.4 0 0 0-1.7-1l-.4-2.5a.5.5 0 0 0-.5-.4h-3.8a.5.5 0 0 0-.5.4l-.4 2.5a7.4 7.4 0 0 0-1.7 1l-2.4-1a.5.5 0 0 0-.6.2L2.6 8.8a.5.5 0 0 0 .1.6l2 1.6a7.6 7.6 0 0 0 0 2l-2 1.6a.5.5 0 0 0-.1.6l1.9 3.3c.1.2.4.3.6.2l2.4-1c.5.4 1.1.7 1.7 1l.4 2.5c0 .2.3.4.5.4h3.8c.2 0 .5-.2.5-.4l.4-2.5c.6-.3 1.2-.6 1.7-1l2.4 1c.2.1.5 0 .6-.2l1.9-3.3a.5.5 0 0 0-.1-.6zM12 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z"/></svg>',
  note: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M9 3v11.3A3.5 3.5 0 1 0 11 17.5V8h7V3z"/></svg>',
  left: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" d="M15 4 7 12l8 8"/></svg>',
  right: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" d="m9 4 8 8-8 8"/></svg>',
  mouse: '<svg viewBox="0 0 24 32" aria-hidden="true"><rect x="3" y="2" width="18" height="28" rx="9" fill="#FFF6E6" stroke="currentColor" stroke-width="2.4"/><path d="M12 2v11M3 13h18" stroke="currentColor" stroke-width="2.4" fill="none"/><path d="M12 2a9 9 0 0 0-9 9v2h9z" fill="#E5533D" stroke="currentColor" stroke-width="2.4"/></svg>',
};
const LINK_CREDITS = '<nav class="credits" aria-label="クレジット"><a href="https://developer.nvidia.com/orca/amazon-lumberyard-bistro" target="_blank" rel="noopener noreferrer">Bistro / Amazon Lumberyard (CC BY 4.0)</a><a href="https://threejs.org/" target="_blank" rel="noopener noreferrer">Three.js</a><a href="https://rapier.rs/" target="_blank" rel="noopener noreferrer">Rapier</a></nav>';

const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const fmtTime = (s = 0) => `${String(Math.floor(Math.max(0, s) / 60)).padStart(2, '0')}:${(Math.max(0, s) % 60).toFixed(2).padStart(5, '0')}`;
export const rankLabel = (rank) => `${rank}位`;
/** 設定パネルに出すクレジット文字列（BGM 提供元が確定したら main.js から setCredits で差し替える）。 */
export const DEFAULT_CREDITS = ['音楽：魔王魂 / 効果音：効果音ラボ'];
/** ←→ / A・D で隣のキャラ id を返す（端は反対側へ回る）。order = 画面上の左→右の id 配列（省略時は DRIVERS 順）。 */
export function nextDriverId(current, direction, order = DRIVERS.map((d) => d.id)) {
  const ids = order?.length ? order : DRIVERS.map((d) => d.id);
  const i = Math.max(0, ids.indexOf(current));
  return ids[(i + (direction < 0 ? -1 : 1) + ids.length) % ids.length];
}
const iconButtons = (muted) => `<div class="top-icons"><button class="icon-btn" data-action="openSettings" aria-label="設定">${ICONS.gear}</button><button class="icon-btn" data-action="toggleAudio" data-audio aria-label="音" aria-pressed="${!muted}" data-off="${muted}">${ICONS.note}</button></div>`;

export class RaceUI {
  constructor(root, actions = {}) {
    this.root = root;
    this.actions = actions;
    this.mapCache = null;
    this.modalHandlers = null;
    this.order = DRIVERS.map((d) => d.id); // アイコンの並び（画面上の左→右）
    this.credits = [...DEFAULT_CREDITS];
    this.transientTimers = new Set();
    this.screen =document.createElement('div');
    this.screen.className = 'screen-layer';
    this.modal = document.createElement('div');
    this.modal.className = 'modal-layer';
    root.append(this.screen, this.modal);
    root.addEventListener('click', (e) => {
      const d = e.target.closest('[data-driver]');
      if (d) { this.actions.selectDriver?.(d.dataset.driver); return; }
      const a = e.target.closest('[data-action]');
      if (a) this.actions[a.dataset.action]?.(a.dataset.arg, e);
    });
    root.addEventListener('input', (e) => {
      if (e.target.dataset.setting) this.actions.settingChange?.(e.target.dataset.setting, e.target.value);
    });
    root.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab' || !this.hasModal) return;
      const items = [...this.modal.querySelectorAll('button,input,select,a[href]')];
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
  }

  /** 3D で見えている左→右の並びに合わせて、アイコンの並びを決める（未知の id は無視・足りない分は後ろへ）。 */
  setSelectionOrder(ids) {
    const known = DRIVERS.map((d) => d.id);
    const list = (ids || []).filter((id, i, arr) => known.includes(id) && arr.indexOf(id) === i);
    this.order = [...list, ...known.filter((id) => !list.includes(id))];
  }
  setCredits(list) { this.credits = (Array.isArray(list) ? list : [list]).map(String).filter(Boolean); }

  /** トースト・ポップ・縁フラッシュを全部すぐ消す（画面遷移のたびに呼ぶ）。 */
  clearTransient() {
    clearTimeout(this.toastTimer); clearTimeout(this.popTimer);
    for (const t of this.transientTimers) clearTimeout(t);
    this.transientTimers.clear();
    document.querySelectorAll('.toast, .pop-text, .edge-flash').forEach((e) => e.remove());
    this.screen.querySelector('#hud-item')?.classList.remove('item-get');
  }
  #later(fn, ms) {
    const t = setTimeout(() => { this.transientTimers.delete(t); fn(); }, ms);
    this.transientTimers.add(t);
    return t;
  }

  /** コーヒー取得：HUD のアイテム枠が弾んで光る。 */
  pulseItem() {
    const pill = this.screen.querySelector('#hud-item');
    if (!pill) return;
    pill.classList.remove('item-get'); void pill.offsetWidth; pill.classList.add('item-get');
    this.#later(() => pill.classList.remove('item-get'), 700);
  }
  /** 画面の縁が 0.25 秒だけ温かく光る。 */
  edgeFlash() {
    document.querySelectorAll('.edge-flash').forEach((e) => e.remove());
    const e = document.createElement('div');
    e.className = 'edge-flash'; e.setAttribute('aria-hidden', 'true');
    this.root.append(e);
    this.#later(() => e.remove(), 320);
  }

  get hasModal(){ return this.modal.childElementCount > 0; }
  /** Enter で押す主ボタン（モーダルが開いていればその中）。 */
  primaryButton() { return (this.hasModal ? this.modal : this.screen).querySelector('[data-primary]'); }

  // ---- モーダル（設定・操作説明） ----
  #openModal(html, { onOk = null, onCancel = null } = {}) {
    this.#clearModal(false);
    this.modalReturnFocus = document.activeElement;
    this.modalHandlers = { onOk, onCancel };
    this.modal.innerHTML = html;
    this.modal.querySelector('[data-primary]')?.focus();
  }
  #clearModal(restoreFocus) {
    this.modal.innerHTML = '';
    if (restoreFocus && this.modalReturnFocus?.isConnected) this.modalReturnFocus.focus?.();
    this.modalReturnFocus = null;
  }
  /** OK で閉じる。コールバックは閉じてから呼ぶ。 */
  modalOk() { const h = this.modalHandlers; this.modalHandlers = null; this.#clearModal(true); h?.onOk?.(); }
  /** Esc / × で閉じる。閉じたら true。 */
  modalCancel() {
    if (!this.hasModal) return false;
    const h = this.modalHandlers; this.modalHandlers = null; this.#clearModal(true); h?.onCancel?.(); return true;
  }
  closeModalSilently() { this.modalHandlers = null; this.#clearModal(false); }

  showSettings({ sensitivity = 1, volume = 0.6, quality = 'standard' } = {}) {
    this.#openModal(`<div class="modal" role="dialog" aria-modal="true" aria-label="設定"><div class="modal-card settings-card">
      <div class="modal-head"><h2>設定</h2><button class="icon-btn small" data-action="modalCancel" aria-label="閉じる">×</button></div>
      <label class="field"><span>視点の感度</span><input data-setting="sensitivity" type="range" min="0.5" max="1.5" step="0.1" value="${sensitivity}"></label>
      <label class="field"><span>音量</span><input data-setting="volume" type="range" min="0" max="1" step="0.1" value="${volume}"></label>
      <label class="field"><span>画質</span><select data-setting="quality"><option value="standard" ${quality === 'standard' ? 'selected' : ''}>標準</option><option value="low" ${quality === 'low' ? 'selected' : ''}>軽量</option></select></label>
      <button class="btn btn-ghost" data-action="tutorial">操作説明をもう一度</button>
      <button class="btn btn-primary" data-primary data-action="modalOk">閉じる</button>
      <p class="credit-lines">${this.credits.map(esc).join('<br>')}</p>${LINK_CREDITS}</div></div>`);
  }

  showTutorial({ onDone = null, onCancel = null } = {}) {
    this.#openModal(`<div class="modal" role="dialog" aria-modal="true" aria-label="操作説明"><div class="modal-card tutorial-card">
      <ul class="keys">
        <li><span class="keycaps"><kbd>W</kbd><kbd>S</kbd></span><span class="verb">進む・止まる</span></li>
        <li><span class="keycaps"><kbd>A</kbd><kbd>D</kbd></span><span class="verb">曲がる</span></li>
        <li><span class="keycaps"><kbd class="wide">Space</kbd></span><span class="verb">ジャンプ<small>空中でもう一回 = トリック</small></span></li>
        <li><span class="keycaps mouse">${ICONS.mouse}</span><span class="verb"><b class="verb-key">クリック</b>コーヒーでブースト</span></li>
      </ul>
      <button class="btn btn-primary" data-primary data-action="modalOk">わかった</button></div></div>`, { onOk: onDone, onCancel });
  }

  // ---- 画面 ----
  showLoading(message = '読み込み中…') {
    const e = this.screen.querySelector('.loading-status');
    if (e) { e.textContent = message; return; }
    this.screen.innerHTML = `<section class="screen loading-screen"><div class="loading-card"><h1 class="logo">BISTRO KART</h1><div class="loading-dots"><i></i><i></i><i></i></div><p class="loading-status" role="status">${esc(message)}</p></div></section>`;
  }

  showError(message) {
    this.screen.innerHTML = `<section class="screen"><div class="dialog"><h2>読み込めませんでした</h2><pre class="error-detail">${esc(message)}</pre><button class="btn btn-primary" data-primary data-action="retry">もう一回</button></div></section>`;
  }

  showTitle({ muted = true } = {}) {
    this.clearTransient();
    this.screen.innerHTML = `<section class="screen title-screen">${iconButtons(muted)}<div class="title-bottom"><h1 class="logo">BISTRO KART</h1><button class="btn btn-primary btn-lg" data-primary data-action="toSelect">あそぶ</button></div></section>`;
  }

  showSelection({ selected = 'croissant', muted = true } = {}) {
    this.clearTransient();
    const c = DRIVERS.find((d) => d.id === selected) || DRIVERS[0];
    this.screen.innerHTML = `<section class="screen select-screen">${iconButtons(muted)}
      <h2 class="char-name" id="char-name">${esc(c.name)}</h2>
      <button class="arrow arrow-left" data-action="cycle" data-arg="-1" aria-label="前のキャラ">${ICONS.left}</button>
      <button class="arrow arrow-right" data-action="cycle" data-arg="1" aria-label="次のキャラ">${ICONS.right}</button>
      <div class="select-bottom">
        <div class="driver-options" role="group" aria-label="キャラ">${this.order.map((id) => DRIVERS.find((d) => d.id === id)).map((d) => `<button class="driver-chip" data-driver="${d.id}" aria-pressed="${d.id === selected}" aria-label="${d.name}" style="--racer:${d.color}"><span aria-hidden="true">${d.icon}</span></button>`).join('')}</div>
        <button class="btn btn-primary btn-lg" data-primary data-action="start">このキャラでスタート</button>
      </div>
      <button class="back-link" data-action="toTitle"><kbd>Esc</kbd> 戻る</button></section>`;
  }

  /** キャラ切替時：名前とアイコンだけ差し替える（画面は作り直さない）。 */
  updateSelection(selected) {
    const c = DRIVERS.find((d) => d.id === selected) || DRIVERS[0];
    const name = this.screen.querySelector('#char-name');
    if (name) { name.textContent = c.name; name.classList.remove('name-pop'); void name.offsetWidth; name.classList.add('name-pop'); }
    this.screen.querySelectorAll('[data-driver]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.driver === selected)));
  }

  showRace({ mode = 'racing', countdown = '', muted = true } = {}) {
    this.clearTransient(); // カウントダウン開始・一時停止・再開のたびに残りのトースト/ポップを消す
    this.screen.innerHTML = `<section class="hud" aria-label="レース画面">
      <div class="hud-rank"><div class="rank-line"><strong id="hud-place">1</strong><span class="rank-unit">位</span><span class="rank-total">/4</span></div><div class="lap-line"><span id="hud-lap">LAP 1/2</span><span id="hud-time">00:00.00</span></div></div>
      <div class="route-cue"><span id="hud-direction">↑</span><small id="hud-turn"></small></div>
      <div class="map-card"><canvas id="minimap" width="240" height="168" aria-hidden="true"></canvas></div>
      <div class="boost-pill" id="hud-item" data-show="false">クリックでブースト</div>
      <div class="speed-value"><strong id="hud-speed">0</strong><span>km/h</span></div>
      <div class="boost-streaks" aria-hidden="true"></div></section>
      ${countdown !== '' ? `<div class="countdown count-pop" role="status" data-go="${countdown === 'GO!'}">${esc(countdown)}</div>` : ''}
      ${mode === 'paused' ? `<section class="screen pause-screen">${iconButtons(muted)}<div class="pause-buttons"><button class="btn btn-primary btn-lg" data-primary data-action="resume">再開</button><button class="btn btn-ghost btn-lg" data-action="retry">最初から</button><button class="btn btn-ghost btn-lg" data-action="menu">メニューへ</button></div></section>` : ''}`;
    if (mode === 'paused') this.screen.querySelector('[data-primary]')?.focus();
  }

  showResults({ rank = 4, quip = true, newBest = false, rows = [], muted = true } = {}) {
    this.clearTransient();
    this.screen.innerHTML = `<section class="screen results-screen"><div class="results-panel">
      <p class="result-rank"><b>${rank}</b>位</p>
      ${quip ? `<p class="result-quip" data-rank="${rank}">${esc(RESULT_QUIPS[rank] || RESULT_QUIPS[4])}</p>` : ''}
      ${newBest ? '<p class="best-badge">ベスト更新！</p>' : ''}
      <ol class="standings">${rows.map((r, i) => {
        const d = DRIVERS[r.index];
        return `<li class="${r.isPlayer ? 'your-result' : ''}"><span class="st-rank">${i + 1}</span><span class="st-icon" style="--racer:${d.color}" aria-hidden="true">${d.icon}</span><span class="st-name">${esc(d.name)}</span><strong class="st-time">${r.time === null ? '--:--.--' : fmtTime(r.time)}</strong></li>`;
      }).join('')}</ol>
      <div class="btn-col"><button class="btn btn-primary btn-lg" data-primary data-action="retry">もう一回</button><button class="btn btn-ghost btn-lg" data-action="menu">キャラを変える</button></div></div></section>`;
  }

  updateHud({ place = 1, lap = 1, laps = 2, elapsed = 0, speed = 0, item, progress, player, courseData } = {}) {
    const set = (id, v) => { const e = this.screen.querySelector(`#${id}`); if (e && e.textContent !== String(v)) e.textContent = v; };
    set('hud-place', place);
    set('hud-lap', `LAP ${Math.min(laps, Math.max(1, lap))}/${laps}`);
    set('hud-time', fmtTime(elapsed));
    set('hud-speed', Math.round(Math.abs(speed) * 3.6));
    const pill = this.screen.querySelector('#hud-item');
    if (pill && item) {
      const show = item.available && !item.active;
      if (pill.dataset.show !== String(show)) pill.dataset.show = String(show);
      this.root.classList.toggle('is-boosting', !!item.active);
    }
    if (courseData && progress && player) {
      const ps = courseData.points, p = player.getPosition(), q = ps[(progress.nextGateIndex + 10) % ps.length];
      let a = Math.atan2(-(q[0] - p[0]), -(q[2] - p[2])) - player.getYaw();
      a = Math.atan2(Math.sin(a), Math.cos(a));
      set('hud-direction', Math.abs(a) < 0.2 ? '↑' : a > 0 ? '↰' : '↱');
      set('hud-turn', Math.abs(a) < 0.2 ? '' : a > 0 ? '左カーブ' : '右カーブ');
    }
  }

  /** 空中ヒントのカードは廃止。ブースト中の演出だけ切り替える。 */
  updateAction(action, boosting = false) { this.root.classList.toggle('is-boosting', !!boosting); }

  setCountdown(value) {
    const e = this.screen.querySelector('.countdown');
    if (!e) return;
    e.textContent = value;
    e.dataset.go = String(value === 'GO!');
    e.classList.remove('count-pop'); void e.offsetWidth; e.classList.add('count-pop');
  }
  removeCountdown() { this.screen.querySelector('.countdown')?.remove(); }
  setAudioLabel(muted) {
    this.root.querySelectorAll('[data-audio]').forEach((e) => { e.dataset.off = String(muted); e.setAttribute('aria-pressed', String(!muted)); });
  }
  recoveryFade(out, duration = 0.18) {
    let e = document.querySelector('#recovery-fade');
    if (!e) { e = document.createElement('div'); e.id = 'recovery-fade'; document.body.append(e); }
    e.style.transition = `opacity ${duration}s linear`;
    e.style.opacity = out ? '1' : '0';
  }

  drawMinimap(course, vehicles, playerIndex) {
    const canvas = this.screen.querySelector('#minimap');
    if (!canvas || !course?.points?.length) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (this.mapCache?.course !== course) {
      const xs = course.points.map((p) => p[0]), zs = course.points.map((p) => p[2]);
      this.mapCache = { course, minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
    }
    const { minX, maxX, minZ, maxZ } = this.mapCache, w = canvas.width, h = canvas.height;
    const scale = Math.min((w - 30) / Math.max(1, maxX - minX), (h - 26) / Math.max(1, maxZ - minZ));
    const pt = (x, z) => [w / 2 + (x - (minX + maxX) / 2) * scale, h / 2 - (z - (minZ + maxZ) / 2) * scale];
    ctx.clearRect(0, 0, w, h);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.beginPath();
    course.points.forEach((p, i) => { const [x, y] = pt(p[0], p[2]); if (!i) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.closePath();
    ctx.strokeStyle = '#2B2320'; ctx.lineWidth = 6; ctx.stroke();
    ctx.strokeStyle = '#FFF6E6'; ctx.lineWidth = 2.2; ctx.stroke();
    const s = pt(course.points[0][0], course.points[0][2]);
    ctx.fillStyle = '#F4C152'; ctx.fillRect(s[0] - 3.5, s[1] - 3.5, 7, 7);
    vehicles.forEach((v, i) => {
      const p = v.getPosition(), [x, y] = pt(p[0], p[2]);
      ctx.save(); ctx.translate(x, y);
      if (i === playerIndex) {
        ctx.rotate(Math.atan2(Math.cos(v.getYaw()), -Math.sin(v.getYaw())));
        ctx.beginPath(); ctx.moveTo(9, 0); ctx.lineTo(-6, -6); ctx.lineTo(-2, 0); ctx.lineTo(-6, 6); ctx.closePath();
        ctx.fillStyle = '#E5533D'; ctx.strokeStyle = '#FFF6E6'; ctx.lineWidth = 2; ctx.stroke(); ctx.fill();
      } else {
        ctx.beginPath(); ctx.arc(0, 0, 4.5, 0, Math.PI * 2); ctx.fillStyle = DRIVERS[i].color; ctx.fill();
        ctx.strokeStyle = '#2B2320'; ctx.lineWidth = 1.5; ctx.stroke();
      }
      ctx.restore();
    });
  }

  pop(text, duration = 800) {
    let e = document.querySelector('#pop-text');
    if (e) e.remove();
    e = document.createElement('div');
    e.id = 'pop-text'; e.className = 'pop-text'; e.setAttribute('aria-hidden', 'true');
    e.textContent = text; e.style.animationDuration = `${duration}ms`;
    this.root.append(e);
    clearTimeout(this.popTimer);
    this.popTimer = setTimeout(() => e.remove(), duration + 50);
  }

  toast(text, duration = 1900) {
    clearTimeout(this.toastTimer);
    let e = this.root.querySelector('#hud-message');
    if (!e) { e = document.createElement('div'); e.id = 'hud-message'; e.className = 'toast'; e.setAttribute('role', 'status'); this.root.append(e); }
    e.textContent = text;
    this.toastTimer = setTimeout(() => e.remove(), duration);
  }
}
