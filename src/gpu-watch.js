'use strict';
// Main process side of the 3D view: notes what goes wrong with the graphics process and with the window.
const fs = require('node:fs');

const TEN_MINUTES = 10 * 60 * 1000;

/**
 * log(text) writes to the problem log, send(state) tells the window.
 * Chromium starts a dead graphics process again by itself. After 3 deaths it gives up on graphics and after
 * 3 more it ends the whole app ("GPU process isn't usable. Goodbye."), so 3D stays off after the second one.
 */
function watchGpu({ app, file, log = () => {}, send = () => {}, now = () => Date.now() }) {
  let deaths = [];
  const state = () => {
    deaths = deaths.filter((t) => now() - t < TEN_MINUTES);
    return { deaths: deaths.length, allow3d: deaths.length < 2 };
  };
  app.on('child-process-gone', (_e, d) => {
    if (d.type !== 'GPU' || d.reason === 'clean-exit') return;
    deaths.push(now());
    log(`graphics process gone: ${d.reason}, exit code ${d.exitCode}, WebGL is now ${app.getGPUFeatureStatus().webgl}`);
    send(state());
  });
  return {
    state,
    // A mark on disk while 3D starts. Written at once: a note in localStorage is lost when the app dies within 5 seconds.
    starting() { fs.writeFileSync(file, new Date(now()).toISOString()); },
    fine() { fs.rmSync(file, { force: true }); }, // 3D has been running well for a few seconds, or was closed
    diedLastTime() { return fs.existsSync(file); }, // the app or the computer went down while 3D started
  };
}

/** Loads the page again, without 3D, when its process has died. Without this the window stays empty. */
function reviveWindow({ win, load, log = () => {}, now = () => Date.now() }) {
  let deaths = [];
  win.webContents.on('render-process-gone', (_e, d) => {
    log(`window process gone: ${d.reason}, exit code ${d.exitCode}`);
    if (d.reason === 'clean-exit' || win.isDestroyed()) return;
    deaths = deaths.filter((t) => now() - t < TEN_MINUTES);
    deaths.push(now());
    if (deaths.length <= 3) load();
  });
}

module.exports = { watchGpu, reviveWindow };
