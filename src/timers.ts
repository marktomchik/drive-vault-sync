/** Timers with names: starting one again replaces it, and all of them can be ended together. */
export class Timers<Name extends string> {
  private running = new Map<Name, () => void>();

  after(name: Name, ms: number, run: () => void) {
    this.stop(name);
    const id = window.setTimeout(() => {
      this.running.delete(name);
      run();
    }, ms);
    this.running.set(name, () => window.clearTimeout(id));
  }

  every(name: Name, ms: number, run: () => void) {
    this.stop(name);
    const id = window.setInterval(run, ms);
    this.running.set(name, () => window.clearInterval(id));
  }

  isRunning(name: Name): boolean {
    return this.running.has(name);
  }

  /** True when there was something to stop. */
  stop(name: Name): boolean {
    this.running.get(name)?.();
    return this.running.delete(name);
  }

  stopAll() {
    for (const name of [...this.running.keys()]) this.stop(name);
  }
}
