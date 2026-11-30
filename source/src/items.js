export class BoostItem {
  constructor({ boostSeconds = 1.2 } = {}) {
    this.boostSeconds = Number.isFinite(boostSeconds) && boostSeconds > 0 ? boostSeconds : 1.2;
    this.cooldownSeconds = 0;
    this.boostRemaining = 0;
    this.cooldownRemaining = 0;
    this.available = false;
    this.uses = 0;
  }

  grant() {
    if (this.available) return false;
    this.available = true;
    return true;
  }

  tryUse({ raceActive = false } = {}) {
    if (!raceActive || !this.available || this.active) return false;
    this.available = false;
    this.boostRemaining = this.boostSeconds;
    this.uses += 1;
    return true;
  }

  step(dt) {
    if (!Number.isFinite(dt) || dt <= 0) return;
    this.boostRemaining = Math.max(0, this.boostRemaining - dt);
    if (this.boostRemaining < 1e-9) this.boostRemaining = 0;
  }

  get active() { return this.boostRemaining > 0; }
  get cooldown() { return this.cooldownRemaining; }
}
