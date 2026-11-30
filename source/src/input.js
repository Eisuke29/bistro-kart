const KEY_CODES = new Set(['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

export class InputController {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.keys = new Set();
    this.lookX = 0;
    this.lookY = 0;
    this.resetRequested = false;
    this.actionRequested = false;
    this.running = false;
    this.lastPointerLocked = false;
    this.bound = false;
    this.#bind();
  }

  #bind() {
    if (this.bound) return;
    this.bound = true;
    window.addEventListener('keydown', (event) => {
      if (event.code === 'Escape' && !event.repeat) {
        this.callbacks.onPause?.('Escape');
        return;
      }
      if (event.code === 'KeyP' && !event.repeat) {
        event.preventDefault();
        this.callbacks.onPause?.('P');
        return;
      }
      if (event.code === 'KeyR' && !event.repeat && this.running) {
        event.preventDefault();
        this.resetRequested = true;
        return;
      }
      if(event.code === 'Space' && this.running){
        event.preventDefault();
        if(!event.repeat)this.actionRequested=true;
        this.actionHeld=true;
        return;
      }
      if (KEY_CODES.has(event.code)) {
        this.keys.add(event.code);
        event.preventDefault();
      }
    });
    window.addEventListener('keyup', (event) => {
      if (event.code === 'Space') this.actionHeld = false;
      this.keys.delete(event.code);
    });
    window.addEventListener('blur', () => {
      this.clear();
      this.callbacks.onFocusLost?.('window blur');
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.clear();
        this.callbacks.onFocusLost?.('document hidden');
      }
    });
    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === this.canvas;
      if (this.lastPointerLocked && !locked) {
        this.clear();
        this.callbacks.onLockLost?.();
      }
      this.lastPointerLocked = locked;
    });
    document.addEventListener('pointerlockerror', () => {
      this.pointerLockFailed = true;
      this.callbacks.onMessage?.('マウスロックを使えません（キーボードで操作できます）');
    });
    document.addEventListener('mousemove', (event) => {
      const locked = document.pointerLockElement === this.canvas;
      const canvasFallback = !locked && this.running && event.target === this.canvas;
      if (!locked && !canvasFallback) return;
      this.lookX += event.movementX || 0;
      this.lookY += event.movementY || 0;
    });
    document.addEventListener('click', (event) => {
      if (event.button !== 0 || event.target !== this.canvas || !this.running) return;
      event.preventDefault();
      this.callbacks.onUseItem?.();
    }, true);
  }

  requestPointerLock() {
    if (typeof this.canvas.requestPointerLock !== 'function') {
      this.pointerLockFailed = true;
      this.callbacks.onMessage?.('マウスロックを使えません（キーボードで操作できます）');
      return false;
    }
    this.pointerLockFailed = false;
    try {
      const result = this.canvas.requestPointerLock();
      if (result && typeof result.catch === 'function') result.catch(() => {
        this.pointerLockFailed = true;
        this.callbacks.onMessage?.('マウスロックを開始できません（キーボードで操作できます）');
      });
      return true;
    } catch {
      this.pointerLockFailed = true;
      this.callbacks.onMessage?.('マウスロックを開始できません（キーボードで操作できます）');
      return false;
    }
  }

  setRunning(running) {
    this.running = Boolean(running);
    if (!this.running) this.clear();
  }

  controls() {
    if (!this.running) return { throttle: 0, brake: 0, steer: 0 };
    const throttle = this.keys.has('KeyW') || this.keys.has('ArrowUp');
    const brake = this.keys.has('KeyS') || this.keys.has('ArrowDown');
    const left = this.keys.has('KeyA') || this.keys.has('ArrowLeft');
    const right = this.keys.has('KeyD') || this.keys.has('ArrowRight');
    return {
      throttle: throttle && !brake ? 1 : 0,
      brake: brake ? 1 : 0,
      steer: Number(left) - Number(right),
    };
  }

  consumeLook() {
    const value = { x: this.lookX, y: this.lookY };
    this.lookX = 0;
    this.lookY = 0;
    return value;
  }

  consumeReset() {
    const requested = this.resetRequested;
    this.resetRequested = false;
    return requested;
  }

  isActionHeld(){return Boolean(this.actionHeld)&&this.running;}
  consumeAction(){const pressed=this.actionRequested;this.actionRequested=false;return pressed;}

  clear() {
    this.keys.clear();
    this.actionHeld = false;
    this.lookX = 0;
    this.lookY = 0;
    this.resetRequested = false;
    this.actionRequested = false;
  }
}
