import fs from "node:fs";

export class RequirementWatcher {
  /** @param {string} cwd @param {() => void} onChange */
  constructor(cwd, onChange) {
    this.cwd = cwd;
    this.onChange = onChange;
    this.timer = undefined;
    this.watcher = undefined;
  }

  start() {
    this.watcher = fs.watch(this.cwd, { recursive: true }, (_event, filename) => {
      const path = String(filename).replaceAll("\\", "/");
      if (!path.startsWith(".requirements/")) return;
      if (/\.(md|jsonl)$/.test(path) === false) return;
      if (path.includes("/.tmp/") || path.includes("/.locks/") || path.includes("/.cache/")) return;
      clearTimeout(this.timer);
      this.timer = setTimeout(this.onChange, 200);
    });
  }

  close() {
    clearTimeout(this.timer);
    this.watcher?.close();
  }
}
