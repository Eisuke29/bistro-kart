import * as THREE from 'three';
import './theme.css';
import './style.css';
import { AudioManager } from './audio.js';
import { FollowCamera } from './camera.js';
import { loadAssetBundle } from './assets.js';
import { RaceGame } from './game.js';
import { InputController } from './input.js';
import { RaceUI, nextDriverId } from './ui.js';
import { vehicleBasis } from './vehicleAxes.js';
import { RaceActions } from './race-actions.js';
import { Effects } from './effects.js';

const canvas = document.querySelector('#race-canvas');
const uiRoot = document.querySelector('#ui-root');
const ui = new RaceUI(uiRoot);
const audio = new AudioManager();
// 設定パネルのクレジット欄。BGM の提供元が確定したらここに足す（W5 の AUDIO_SOURCES.txt と同じ文言にする）。
ui.setCredits(['音楽：魔王魂 / 効果音：効果音ラボ']);
// 効果音は audio.play(name)、BGM は audio.music('menu'|'race'|null)（W5 の API）。
// まだ無い間は何もしない／旧 cue で代用（落ちないようにする）。
const LEGACY_CUE = { countdown: 'count', pickup: 'count', select: 'happy', wall: 'bump', click: null };
function sfx(name) {
  if (typeof audio.play === 'function') { void audio.play(name); return; }
  const kind = name in LEGACY_CUE ? LEGACY_CUE[name] : name;
  if (kind) void audio.cue?.(kind);
}
function music(name) { audio.music?.(name); }
let effects = null;
const shakeApplied = new THREE.Vector3();
const lastWallTimes = [];
const everyThing = () => { ui.clearTransient(); effects?.clear(); };
function saved(key,fallback){try{return JSON.parse(localStorage.getItem(key))??fallback;}catch{return fallback;}}
function save(key,value){try{localStorage.setItem(key,JSON.stringify(value));}catch{/* Private/restricted storage never prevents play. */}}
const stored=saved('bistro-d35-settings',{});
const settings={sensitivity:Math.max(.5,Math.min(1.5,Number(stored.sensitivity)||1)),volume:Math.max(0,Math.min(1,Number(stored.volume) || (stored.volume===0?0:.6))),quality:stored.quality==='low'?'low':'standard'};
let shadowQuality = new URLSearchParams(location.search).get('quality') === 'low' ? 'low' : settings.quality;
settings.quality=shadowQuality;
audio.setVolume(settings.volume);

let renderer;
let scene;
let camera;
let sunLight;
let followCamera;
let game;
let courseMarkers;
let phase = 'loading'; // loading / title / select / tutorial / countdown / racing / paused / results / error
let pausedFrom = 'racing';
let selectedDriver = 'croissant';
let countdownElapsed = 0;
let countdownLabel = null;
let playerFinishAt = null;
let accumulator = 0;
let lastFrameTime = 0;
let lastHudTime = 0;
let soundUpdateTime = 0;
let pausedAt = 0;
let orbitTime = 0;
let orbitStart = null;
let tutorialSeen = saved('bistro-d37-tutorial', false) === true;
let loadingController = null;
let cameraFraming = '';
const blend = { active: false, t: 0, dur: 0.8, fromPos: new THREE.Vector3(), fromQuat: new THREE.Quaternion() };
const hover = { root: null, saved: [] };
let lastPlace = null;
const passLog = new Map();

function renderPixelRatio() {
  // Keep the 3D pixel cost steady on Windows display scaling/high-DPI screens.
  // DOM text remains at native resolution; model and texture data stay intact.
  const budget = shadowQuality === 'low' ? 960 * 600 : 1440 * 900;
  return Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(budget / Math.max(1, innerWidth * innerHeight)));
}

function initializeRenderer() {
  if (!renderer) {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(renderPixelRatio());
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    renderer.shadowMap.enabled = shadowQuality === 'standard';
    renderer.shadowMap.type = THREE.PCFShadowMap;
  }
  if (!scene) {
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0xc7d4d6);
    camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.02, 650);
    camera.position.set(0, 2.4, 5);
    const hemisphere = new THREE.HemisphereLight(0xfff2df, 0x5b4939, 2.05);
    scene.add(hemisphere);
    sunLight = new THREE.DirectionalLight(0xffefdb, 3.0);
    sunLight.position.set(-35, 62, 45);
    sunLight.castShadow = shadowQuality === 'standard';
    sunLight.shadow.mapSize.set(shadowQuality === 'standard' ? 2048 : 512, shadowQuality === 'standard' ? 2048 : 512);
    sunLight.shadow.camera.left = -45;
    sunLight.shadow.camera.right = 45;
    sunLight.shadow.camera.top = 45;
    sunLight.shadow.camera.bottom = -45;
    sunLight.shadow.camera.near = 1;
    sunLight.shadow.camera.far = 150;
    sunLight.shadow.camera.updateProjectionMatrix();
    sunLight.shadow.bias = -0.00012;
    scene.add(sunLight.target);
    scene.add(sunLight);
    followCamera = new FollowCamera(camera);
    effects = new Effects(scene);
    effects.setCamera(camera, renderer.domElement.height);
  }
  window.addEventListener('resize', onResize);
}

function onResize() {
  if (!renderer || !camera) return;
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(renderPixelRatio());
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  cameraFraming = '';
}

/**
 * 選択画面のアイコン並び＝3D で見えている4台の左→右。
 * 選択カメラは「選んだ車の正面から、グリッドを振り返る」向き（camera.js の front）。
 * その画面の右方向は車の right の逆（-R）なので、各車の位置を -R に射影した値の小さい順 = 画面の左から。
 * 実際の画面への射影との一致は QA（qa_select_order.py）で確認する。
 */
function selectionScreenOrder() {
  const { right } = vehicleBasis(game.player.getYaw());
  return game.vehicles
    .map((v, i) => { const p = v.getPosition(); return { id: DRIVER_IDS[i], x: -(p[0] * right.x + p[2] * right.z) }; })
    .sort((a, b) => a.x - b.x)
    .map((e) => e.id);
}
const DRIVER_IDS = ['croissant', 'macaron', 'baguette', 'coffee']; // game.js の DRIVER_ORDER と同じ（車の index 順）
function currentOrder() { return ui.order; }
function renderMenu() {
  if (game) ui.setSelectionOrder(selectionScreenOrder());
  ui.showSelection({ selected: selectedDriver, muted: audio.muted });
}
function renderTitle() { ui.showTitle({ muted: audio.muted }); }
function resultData() {
  const time = game.playerProgress.finishedAt;
  const previous = saved('bistro-d35-best', null);
  let best = previous;
  if (time !== null && (!previous || time < previous)) { best = time; save('bistro-d35-best', best); }
  return {
    rank: getCurrentPlace(), muted: audio.muted, best,
    newBest: time !== null && Boolean(previous) && time < previous,
    rows: game.getRanks().map((r) => ({ index: r.index, isPlayer: r.index === game.playerIndex, time: game.progresses[r.index].finishedAt })),
  };
}
function renderResults() { ui.showResults(resultData()); }
function applySetting(name,value){
  if(name==='sensitivity')settings.sensitivity=Math.max(.5,Math.min(1.5,Number(value)||1));
  if(name==='volume'){settings.volume=Math.max(0,Math.min(1,Number(value)||0));audio.setVolume(settings.volume);}
  if(name==='quality'){
    shadowQuality=value==='low'?'low':'standard';settings.quality=shadowQuality;
    renderer.shadowMap.enabled=shadowQuality==='standard';sunLight.castShadow=shadowQuality==='standard';
    for(const mesh of game.cityMeshes)mesh.castShadow=shadowQuality==='standard';
    renderer.setPixelRatio(renderPixelRatio());renderer.shadowMap.needsUpdate=true;
  }
  save('bistro-d35-settings',settings);
}

function startBlend(duration = 0.8) {
  if (!camera) return;
  blend.active = true; blend.t = 0; blend.dur = duration;
  blend.fromPos.copy(camera.position); blend.fromQuat.copy(camera.quaternion);
}

function enterSelectState() {
  everyThing();
  ui.recoveryFade(false, 0);
  setHover(null);
  input.setRunning(false);
  audio.setPaused(true);
  if (document.pointerLockElement === canvas) document.exitPointerLock();
  game.resetRun();
  game.selectDriver(selectedDriver);
  followCamera.resetLook();
  accumulator = 0;
  lastFrameTime = performance.now();
}

/** 一時停止・リザルトから「メニューへ / キャラを変える」。 */
function showMenu() {
  ui.closeModalSilently();
  startBlend(0.8);
  phase = 'select';
  enterSelectState();
  renderMenu();
  music('menu');
}

function showTitle() {
  ui.closeModalSilently();
  startBlend(0.8);
  phase = 'title';
  enterSelectState();
  renderTitle();
  music('menu');
}

function toSelect() {
  if (phase !== 'title') return;
  everyThing();
  sfx('click');
  startBlend(0.8);
  followCamera.snap();
  phase = 'select';
  renderMenu();
  game.player.driver.select?.();
}

function setDriver(type) {
  if (!game || phase !== 'select') return;
  const changed = type !== selectedDriver;
  if (!game.selectDriver(type)) return;
  selectedDriver = type;
  setHover(null);
  if (changed) startBlend(0.8);
  ui.updateSelection(type);
  game.player.driver.select?.();
  sfx('select');
}

/** 画面上の右隣／左隣（ui.order = 3D の左→右）へ。 */
function cycleDriver(direction) { setDriver(nextDriverId(selectedDriver, Number(direction) < 0 ? -1 : 1, currentOrder())); }

/** 「このキャラでスタート」：初回だけ操作説明を挟む。 */
function beginRace() {
  if (phase !== 'select' || !game) return;
  if (tutorialSeen) { startCountdown(); return; }
  phase = 'tutorial';
  ui.showTutorial({
    onDone: () => { tutorialSeen = true; save('bistro-d37-tutorial', true); phase = 'select'; startCountdown(); },
    onCancel: () => { phase = 'select'; },
  });
}

function startCountdown() {
  if (!game) return;
  everyThing();
  ui.closeModalSilently();
  ui.recoveryFade(false, 0);
  setHover(null);
  lastWallTimes.length = 0;
  music('race');
  sfx('click');
  game.resetRun();
  game.selectDriver(selectedDriver);
  followCamera.resetLook();
  followCamera.snapBehind?.(game.player, 'countdown'); // カウントダウンは最初から車の真後ろ
  blend.active = false;
  countdownElapsed = 0;
  lastPlace = null;
  passLog.clear();
  countdownLabel = '3';
  playerFinishAt = null;
  input.clear();
  input.setRunning(false);
  input.requestPointerLock();
  phase = 'countdown';
  audio.setPaused(true);
  ui.showRace({ mode: 'countdown', countdown: countdownLabel, muted: audio.muted });
  sfx('countdown');
  accumulator = 0;
  lastFrameTime = performance.now();
}

function pauseGame(reason = '') {
  if (phase !== 'racing' && phase !== 'countdown') return;
  ui.recoveryFade(false, 0);
  pausedFrom = phase;
  pausedAt = performance.now();
  phase = 'paused';
  input.setRunning(false);
  input.clear();
  if (document.pointerLockElement === canvas) document.exitPointerLock();
  audio.setPaused(true);
  void audio.stop();
  ui.showRace({ mode: 'paused', muted: audio.muted });
  updateHud(performance.now());
  accumulator = 0;
  lastFrameTime = performance.now();
}

function resumeGame() {
  if (!game || phase !== 'paused') return;
  everyThing();
  ui.closeModalSilently();
  const next = pausedFrom === 'countdown' ? 'countdown' : 'racing';
  input.clear();
  input.requestPointerLock();
  phase = next;
  input.setRunning(next === 'racing');
  audio.setPaused(next !== 'racing');
  ui.showRace({ mode: next, countdown: next === 'countdown' ? countdownLabel : '', muted: audio.muted });
  accumulator = 0;
  lastFrameTime = performance.now();
}

function retryAction() {
  if (!game) { void loadAndStart(); return; }
  startCountdown();
}

async function toggleAudio() {
  try {
    await audio.toggle();
    ui.setAudioLabel(audio.muted);
  } catch {
    ui.toast('音を開始できません');
  }
}

/** Esc / P。画面ごとに「戻る」か「一時停止」。 */
function onEscape(reason) {
  if (ui.hasModal) { if (reason === 'Escape') ui.modalCancel(); return; }
  if (phase === 'racing' || phase === 'countdown') pauseGame(reason);
  else if (phase === 'paused') { if (performance.now() - pausedAt > 350) resumeGame(); }
  else if (reason === 'Escape' && phase === 'select') showTitle();
}

const input = new InputController(canvas, {
  onPause: (reason) => onEscape(reason || 'P'),
  onFocusLost: (reason) => pauseGame(reason),
  onLockLost: () => pauseGame('pointer lock'),
  onUseItem: () => {
    if (phase !== 'racing' || !game?.useItem()) return;
    sfx('boost');
  },
  onMessage: (message) => { ui.toast(message); },
});

Object.assign(ui.actions, {
  selectDriver: setDriver,
  cycle: cycleDriver,
  toSelect,
  toTitle: showTitle,
  start: beginRace,
  retry: retryAction,
  resume: resumeGame,
  menu: showMenu,
  toggleAudio,
  settingChange: applySetting,
  openSettings: () => ui.showSettings(settings),
  modalOk: () => ui.modalOk(),
  modalCancel: () => ui.modalCancel(),
  tutorial: () => { ui.closeModalSilently(); ui.showTutorial({}); },
});

window.addEventListener('keydown', (event) => {
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
  const inField = event.target.closest?.('input,select,textarea');
  if (event.code === 'Enter' || event.code === 'NumpadEnter') {
    if (!['title', 'select', 'tutorial', 'paused', 'results', 'error'].includes(phase) && !ui.hasModal) return;
    if (inField || event.target.closest?.('#ui-root button, #ui-root a')) return; // フォーカス中のボタンはそのまま押す
    const button = ui.primaryButton();
    if (button) { event.preventDefault(); button.click(); }
    return;
  }
  if (phase === 'select' && !ui.hasModal && !inField) {
    if (event.code === 'ArrowLeft' || event.code === 'KeyA') cycleDriver(-1);
    else if (event.code === 'ArrowRight' || event.code === 'KeyD') cycleDriver(1);
  }
});
// マウスで押したボタンはフォーカスを外す（Enter が「決定」に戻るように）
uiRoot.addEventListener('click', (event) => { if (event.detail > 0) event.target.closest?.('button')?.blur(); });

// 3D キャラのホバー発光：マテリアルは車ごとに別なので、元の emissive を保存して戻す。
function setHover(root) {
  if (hover.root === root) return;
  for (const entry of hover.saved) { entry.material.emissive.copy(entry.color); entry.material.emissiveIntensity = entry.intensity; }
  hover.saved = []; hover.root = root;
  if (!root) return;
  const seen = new Set();
  root.traverse((node) => {
    if (!node.isMesh || node.name === 'contact-shadow') return;
    for (const material of [].concat(node.material)) {
      if (!material?.emissive || seen.has(material) || material.transparent || material.emissive.getHex() !== 0) continue;
      seen.add(material);
      hover.saved.push({ material, color: material.emissive.clone(), intensity: material.emissiveIntensity });
    }
  });
}
function pulseHover(now) {
  if (!hover.root) return;
  const k = 0.5 + 0.5 * Math.sin((now / 1000) * Math.PI * 2 * 1.5 - Math.PI / 2); // 1.5Hz
  for (const { material } of hover.saved) { material.emissive.set(0xF4C152); material.emissiveIntensity = 0.25 * k; }
}

// Menu: click / tap the 3D character. The full-screen UI layer sits above the canvas, so listen there.
const pokeRay = new THREE.Raycaster(), pokePointer = new THREE.Vector2();
let pokeProbeAt = 0;
function pointerOnPlayer(event) {
  if (phase !== 'select' || !game || !camera || !event.target.classList?.contains('screen')) return false;
  pokePointer.set(event.clientX / innerWidth * 2 - 1, -(event.clientY / innerHeight) * 2 + 1);
  pokeRay.setFromCamera(pokePointer, camera);
  return pokeRay.intersectObject(game.player.root, true).some((hit) => hit.object.isMesh && hit.object.name !== 'contact-shadow');
}
uiRoot.addEventListener('pointerdown', (event) => {
  if (!pointerOnPlayer(event)) return;
  if (game.player.driver.poke?.()) sfx('happy');
});
uiRoot.addEventListener('pointermove', (event) => {
  if (event.pointerType === 'touch' || event.timeStamp - pokeProbeAt < 50) return;
  pokeProbeAt = event.timeStamp;
  const onPlayer = pointerOnPlayer(event);
  uiRoot.style.cursor = onPlayer ? 'pointer' : '';
  setHover(onPlayer ? game.player.root : null);
});
uiRoot.addEventListener('pointerleave', () => { uiRoot.style.cursor = ''; setHover(null); });

async function loadAndStart() {
  phase = 'loading';
  input.setRunning(false);
  ui.showLoading('読み込み中…');
  try {
    initializeRenderer();
  } catch (error) {
    phase = 'error';
    ui.showError(`WebGLを使えません: ${error?.message || error}`);
    return;
  }
  loadingController?.abort();
  loadingController = new AbortController();
  try {
    const bundle = await loadAssetBundle({
      signal: loadingController.signal,
      onProgress: (message) => { if (phase === 'loading') ui.showLoading(message); },
    });
    const pmrem = new THREE.PMREMGenerator(renderer);
    const environment = pmrem.fromEquirectangular(bundle.environment);
    scene.environment = environment.texture;
    scene.environmentIntensity = 0.65;
    bundle.environment.dispose();
    pmrem.dispose();
    const createdGame = await RaceGame.create(bundle, scene, { shadowQuality });
    game = createdGame;
    game.actionSystem=new RaceActions({scene,RAPIER:game.player.RAPIER,world:game.world,course:game.course,vehicles:game.vehicles});
    followCamera.setCollisionProbe((origin, direction, distance) => {
      const RAPIER = game.player.RAPIER;
      const hit = game.world.castRay(new RAPIER.Ray(origin, direction), distance, true, undefined, undefined, undefined, undefined, collider => collider.parent()?.isFixed() === true);
      return hit?.timeOfImpact ?? Infinity;
    });
    game.selectDriver(selectedDriver);
    phase = 'title';
    renderTitle();
    music('menu');
    lastFrameTime = performance.now();
  } catch (error) {
    phase = 'error';
    const message = error?.name === 'AbortError' ? '読み込みを中止しました' : (error?.message || String(error));
    ui.showError(message);
  }
}

const REACT_MAP = { jump: 'jump', hop: 'jump', trick: 'trick', ring: 'pickup', pickup: 'pickup', bump: 'bump', tumble: 'tumble' };
function reactToEvent(event) {
  const driver = game.vehicles[event.vehicleIndex]?.driver;
  if (!driver?.react) return;
  const kind = event.type === 'landing' ? (event.quality === 'nice' || event.quality === 'ring' ? 'landing-nice' : null) : REACT_MAP[event.type];
  if (kind) driver.react(kind);
}

const vpos = (index) => game.vehicles[index].getPosition();
const vgetter = (index) => () => (game ? game.vehicles[index].getPosition() : null);

/** 演出：イベントごとの粒・リング・揺れ。プレイヤー以外はカメラから8m以内だけ。 */
function eventEffects(event) {
  if (!effects || !game.vehicles[event.vehicleIndex]) return;
  const isPlayer = event.vehicleIndex === game.playerIndex;
  const vehicle = game.vehicles[event.vehicleIndex], p = vehicle.getPosition();
  if (!effects.near(p, isPlayer)) return;
  switch (event.type) {
    case 'jump': case 'hop': effects.jumpDust(p, vehicle.getYaw()); break;
    case 'trick': effects.trickSparks(vgetter(event.vehicleIndex)); break;
    case 'landing': effects.landing(p, event.quality === 'nice' || event.quality === 'ring' || event.boostSeconds > 0); break;
    case 'bump': effects.jumpDust(p, vehicle.getYaw()); break;
    case 'tumble':
      effects.tumbleStars(vgetter(event.vehicleIndex));
      if (event.cause === 'obstacle') effects.debris(p);
      break;
    case 'obstacle': case 'obstacle-bounce': effects.debris(p); break; // W3 が障害物の跳ね返りイベントを出したら拾う
    case 'finish': case 'player-finish': if (isPlayer) effects.confetti(); break;
    default: break;
  }
}

function handleEvents(events) {
  for (const event of events) {
    reactToEvent(event);
    eventEffects(event);
    const mine = event.vehicleIndex === game.playerIndex;
    if (event.type === 'player-finish') {
      playerFinishAt = performance.now();
      ui.toast('ゴール！', 4000);
      sfx('finish');
    } else if (event.type === 'recover') {
      if (mine) ui.recoveryFade(event.stage === 'out', event.duration);
    } else if (event.type === 'pickup') {
      // コーヒー取得：バースト＋衝撃リング、枠の弾み、縁フラッシュ、ポップ
      if (effects) effects.coffee(vpos(event.vehicleIndex));
      ui.pulseItem(); ui.edgeFlash(); ui.pop('COFFEE GET!', 900);
      sfx('pickup');
    } else if (mine) {
      if (event.type === 'jump' || event.type === 'hop') { ui.pop('JUMP!'); sfx('jump'); }
      if (event.type === 'trick') { ui.pop('TRICK!'); sfx('trick'); }
      if (event.type === 'ring') sfx('boost');
      if (event.type === 'landing') {
        const nice = event.quality === 'nice' || event.boostSeconds > 0;
        if (nice) ui.pop('NICE LANDING +BOOST');
        sfx(nice ? 'nice' : 'land');
      }
      if (event.type === 'tumble') { ui.pop('くるりん！'); sfx('tumble'); }
      if (event.type === 'bump') sfx('bump');
    }
  }
}

/** 毎フレームの状態から出す演出：ブーストの尾・空中の星・壁ヒット火花（vehicle.lastWallImpact.time の変化で検出）。 */
function frameEffects(dt) {
  if (!effects || !game) return;
  game.vehicles.forEach((vehicle, index) => {
    const p = vehicle.getPosition(), isPlayer = index === game.playerIndex;
    const state = game.actionSystem?.getState(index);
    const impact = vehicle.lastWallImpact;
    if (impact && Number.isFinite(impact.time) && impact.time !== lastWallTimes[index]) {
      lastWallTimes[index] = impact.time;
      if (effects.near(p, isPlayer)) {
        effects.wallSparks(p, impact.normal, impact.speedInto / 3);
        if (isPlayer) { effects.shake(0.04, 0.15); if (impact.speedInto > 0.5) sfx('wall'); }
      }
    }
    if (!effects.near(p, isPlayer)) return;
    const boosting = vehicle.boostActive || (isPlayer && game.item.active) || state?.boostRemaining > 0;
    if (boosting) effects.boostTrail('b' + index, p, vehicle.getYaw(), vehicle.getHorizontalSpeed?.() ?? 0, dt);
    if (state?.airborne && !state.bumpFlight) effects.starTrail('s' + index, [p[0], p[1] + (state.height || 0), p[2]], dt);
  });
}
function getCurrentPlace() {
  if (!game) return 1;
  return game.getRanks().findIndex((entry) => entry.index === game.playerIndex) + 1;
}

// D37: boost lean, finish-pose ranks and overtake/overtaken reactions for all four racers.
function updateActing(now) {
  const ranks = game.getRanks(), pi = game.playerIndex;
  const place = ranks.findIndex((entry) => entry.index === pi) + 1;
  ranks.forEach((entry, position) => {
    if (game.progresses[entry.index].finishedAt !== null) game.vehicles[entry.index].driver.setFinishRank?.(position + 1);
  });
  game.vehicles.forEach((vehicle, index) => {
    if (vehicle.boostActive || (index === pi && game.item.active) || game.actionSystem?.getState(index)?.boostRemaining > 0) vehicle.driver.setBoost?.(true);
  });
  if (game.playerProgress.finishedAt !== null) { lastPlace = null; return; }
  if (lastPlace !== null && place !== lastPlace) {
    const gained = place < lastPlace;
    const rival = gained ? ranks[place] : ranks[place - 2]; // the racer just passed / who just passed us
    if (rival && now - (passLog.get(rival.index) ?? -1e9) > 2000) {
      passLog.set(rival.index, now);
      game.player.driver.react?.(gained ? 'overtake' : 'overtaken');
      game.vehicles[rival.index].driver.react?.(gained ? 'overtaken' : 'overtake');
    }
  }
  lastPlace = place;
}

const COUNT_LABELS = ['3', '2', '1', 'GO!'];
function updateCountdown(delta) {
  countdownElapsed += delta;
  const label = COUNT_LABELS[Math.min(3, Math.floor(countdownElapsed / 0.8))]; // 各0.8秒
  if (label === countdownLabel) return;
  countdownLabel = label;
  ui.setCountdown(label);
  if (label !== 'GO!') { sfx('countdown'); return; }
  phase = 'racing';
  input.setRunning(true);
  audio.setPaused(false);
  sfx('go');
  setTimeout(() => { if (phase === 'racing') ui.removeCountdown(); }, 800);
}

function updateHud(now) {
  if (!game || !['racing', 'countdown', 'paused'].includes(phase)) return;
  const place = getCurrentPlace();
  const progress = game.playerProgress;
  ui.updateHud({
    place,
    lap: progress.completedLaps + 1,
    laps: game.course.laps,
    elapsed: progress.elapsed,
    speed: game.player.speedMps,
    course: game.course.name || 'Bistro',
    item: game.item,
    progress: progress,
    player: game.player,
    courseData: game.course,
    finish: progress.finishedAt !== null,
  });
  ui.updateAction(game.actionSystem?.getState(game.playerIndex),game.player.boostActive);
  if (now - lastHudTime > 200) {
    ui.drawMinimap(game.course, game.vehicles, game.playerIndex);
    lastHudTime = now;
  }
}

function enterResults() {
  everyThing();
  music('menu');
  startBlend(0.8);
  phase = 'results';
  input.setRunning(false);
  audio.setPaused(true);
  void audio.stop();
  game.player.driver.finish?.(getCurrentPlace());
  renderResults();
  if (document.pointerLockElement === canvas) document.exitPointerLock();
  accumulator = 0;
}

function maybeShowResults(now) {
  if (!game || phase !== 'racing' || game.playerProgress.finishedAt === null) return;
  const waitExpired = playerFinishAt !== null && now - playerFinishAt >= 20000;
  if (!game.allFinished() && !waitExpired) return;
  enterResults();
}

/** タイトルの周回カメラ：4台の中心を半径約1.2m・1周40秒で回る。 */
function orbitPose(delta) {
  // D37.3 fix: stay inside the walled lane. Camera sits ahead of the grid on the course,
  // looks back at the four karts and sways slowly left/right (never orbits through the walls).
  orbitTime += delta;
  const positions = game.vehicles.map((v) => v.getPosition());
  const cx = positions.reduce((a, p) => a + p[0], 0) / positions.length;
  const cy = positions.reduce((a, p) => a + p[1], 0) / positions.length;
  const cz = positions.reduce((a, p) => a + p[2], 0) / positions.length;
  const { forward, right } = vehicleBasis(game.player.getYaw());
  const sway = Math.sin((orbitTime / 14) * Math.PI * 2);
  const ahead = 1.15 + 0.15 * Math.sin((orbitTime / 9) * Math.PI * 2);
  const side = 0.28 * sway;
  camera.position.set(cx + forward.x * ahead + right.x * side, cy + 0.30, cz + forward.z * ahead + right.z * side);
  camera.up.set(0, 1, 0);
  camera.lookAt(cx - right.x * side * 0.4, cy + 0.07, cz - right.z * side * 0.4);
  if (Math.abs(camera.fov - 62) > 0.01) { camera.fov = 62; camera.updateProjectionMatrix(); }
}

function animationFrame(now) {
  requestAnimationFrame(animationFrame);
  // 前フレームで足したカメラ揺れを先に戻す（累積させない）
  if (camera && shakeApplied.lengthSq() > 0) { camera.position.sub(shakeApplied); shakeApplied.set(0, 0, 0); }
  const rawDelta = lastFrameTime > 0 ? (now - lastFrameTime) / 1000 : 0;
  lastFrameTime = now;
  const delta = Math.min(Math.max(rawDelta, 0), 0.1);

  if (!document.hidden && game && (phase === 'title' || phase === 'select' || phase === 'tutorial' || phase === 'countdown' || phase === 'racing')) {
    accumulator = Math.min(accumulator + delta, 0.1);
    let steps = 0;
    while (accumulator >= 1 / 60 && steps < 5) {
      const before = phase;
      const events = game.fixedStep(1 / 60, {
        phase: before === 'title' || before === 'tutorial' ? 'select' : before,
        playerControls: before === 'racing' ? input.controls() : { throttle: 0, brake: 0, steer: 0 },
        playerAction:before==='racing'?input.consumeAction():false,
        playerActionHeld:before==='racing'?input.isActionHeld():false,
      });
      accumulator -= 1 / 60;
      steps += 1;
      if (before === 'racing') handleEvents(events);
      if (before === 'racing' && input.consumeReset()) {
        game.respawnPlayer();
      }
    }
    if (phase === 'countdown') updateCountdown(delta);
    if (phase === 'racing') updateActing(now);
    if (phase === 'racing') frameEffects(delta);
    if (phase === 'racing') maybeShowResults(now);
    if (phase === 'racing' || phase === 'countdown') updateHud(now);
    if (phase === 'racing' && now - soundUpdateTime > 90) {
      audio.setEngine(game.player.speedMps, game.item.active);
      soundUpdateTime = now;
    }
  } else {
    accumulator = 0;
    // Results: the physics loop is stopped, so tick the winner's/loser's acting loop by hand.
    if (game && phase === 'results' && !document.hidden) game.player.visual.update(delta, { steer: 0, speed: 0, boost: false, enabled: true });
  }

  if (game && courseMarkers) {
    courseMarkers.update(game.playerProgress.progressDistance, ['countdown', 'racing', 'paused'].includes(phase));
  }
  if (game && followCamera) {
    const showcase = phase === 'results' && innerWidth / innerHeight > 1.3;
    const framing = `${showcase}:${innerWidth}:${innerHeight}`;
    if (framing !== cameraFraming) {
      if (showcase) camera.setViewOffset(innerWidth, innerHeight, -innerWidth * 0.24, 0, innerWidth, innerHeight);
      else camera.clearViewOffset();
      cameraFraming = framing;
    }
    if (phase === 'title') {
      orbitPose(delta);
    } else {
      const mode = phase === 'racing' || (phase === 'paused' && pausedFrom === 'racing') ? 'race'
        : phase === 'countdown' || (phase === 'paused' && pausedFrom === 'countdown') ? 'countdown' : 'front';
      const rawLook = phase === 'racing' ? input.consumeLook() : { x: 0, y: 0 };
      followCamera.update(game.player, { mode, lookDelta: { x: rawLook.x * settings.sensitivity, y: rawLook.y * settings.sensitivity }, dt: delta });
    }
    if (blend.active) { // 画面切替・キャラ切替は0.8秒かけて前のカメラ位置から滑らかに移動
      blend.t += delta;
      const u = Math.min(1, blend.t / blend.dur), k = u * u * (3 - 2 * u);
      const toPos = camera.position.clone(), toQuat = camera.quaternion.clone();
      camera.position.lerpVectors(blend.fromPos, toPos, k);
      camera.quaternion.slerpQuaternions(blend.fromQuat, toQuat, k);
      if (u >= 1) blend.active = false;
    }
  }
  if (phase !== 'select') setHover(null);
  pulseHover(now);
  if (game && sunLight) {
    const target = game.player.root.position;
    sunLight.target.position.set(target.x, target.y, target.z);
    sunLight.position.set(target.x - 35, target.y + 62, target.z + 45);
  }
  if (effects && camera && renderer) {
    effects.setCamera(camera, renderer.domElement.height);
    effects.update(phase === 'paused' || document.hidden ? 0 : delta);
    // 揺れは followCamera / blend の後に足し、次フレームの頭で戻す
    shakeApplied.copy(effects.shakeOffset(camera));
    camera.position.add(shakeApplied);
  }
  if (renderer && scene && camera) renderer.render(scene, camera);
}

requestAnimationFrame((now) => {
  lastFrameTime = now;
  animationFrame(now);
});
void loadAndStart();

// Local integration diagnostics only. Vite removes this branch from production.
if (import.meta.env.DEV && new URLSearchParams(location.search).has('qa')) {
  window.__BISTRO_QA__ = {
    game: () => game,
    graphics: () => ({ scene, camera, renderer, followCamera, sunLight }),
    audio: () => audio,
    effects: () => effects,
    fireEvent: (e) => { handleEvents([e]); },
    clearTransient: everyThing,
    selectionOrder: () => [...ui.order],
    /** QA 専用：全車をゴール扱いにしてリザルトへ。playerRank=1..4 */
    forceFinishForQa: (playerRank = 1) => {
      if (!game || phase !== 'racing') return false;
      const others = game.vehicles.map((_, i) => i).filter((i) => i !== game.playerIndex);
      const order = [...others];
      order.splice(Math.max(0, Math.min(3, playerRank - 1)), 0, game.playerIndex);
      order.forEach((index, position) => {
        const progress = game.progresses[index];
        progress.finishedAt = 58.3 + position * 2.7 + index * 0.01;
        progress.elapsed = progress.finishedAt;
        progress.completedLaps = game.course.laps;
      });
      playerFinishAt = null;
      enterResults();
      return true;
    },
    settings:()=>({...settings}),
    snapshot: () => ({
      version: 'D37-ui', phase, ui: { modal: ui.hasModal, hover: !!hover.root, hoverIntensity: hover.saved[0]?.material.emissiveIntensity ?? null, blend: blend.active }, playerIndex: game?.playerIndex,
      camera: camera?.position.toArray(),
      render: renderer ? { ...renderer.info.render } : null,
      item: game ? { available: game.item.available, active: game.item.active, uses: game.item.uses, cooldown: game.item.cooldown } : null,
      vehicles: game?.vehicles.map((vehicle, index) => ({
        index, position: vehicle.getPosition(), yaw: vehicle.getYaw(), speed: vehicle.getHorizontalSpeed(),
        lap: game.progresses[index].completedLaps, nextGate: game.progresses[index].nextGateIndex,
        finishedAt: game.progresses[index].finishedAt, animation: vehicle.driver.activeAction?.getClip().name,
        action:Object.fromEntries(Object.entries(game.actionSystem?.getState(index)??{}).map(([key,value])=>[key,typeof value==='number'&&!Number.isFinite(value)?null:value])),
      })),
    }),
  };
}
