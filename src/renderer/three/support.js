/* Everything the 3D view needs around the drawing itself. No dependencies, does not import three.js,
   so it can run before the big 3D file is loaded.

     check3d         can this computer show the 3D view, and how much can it take?
     startQuality    which quality level to begin with; pixelRatioFor: how many pixels to draw
     measureRefresh  how fast the screen really is (60, 120, 30 Hz ...)
     createGovernor  lowers the quality when page turns are slow, only between turns
     createLoop      draws a frame only when something changed
     createUploads   sends page pictures to the graphics chip one per frame, not during a turn
     watchContext    what to do when the graphics chip drops the picture
     disposeTree, closeRenderer   give the memory back

   Classic script: window.Support3D. Node: require('./support.js'). */
(function (root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.Support3D = make();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- can this computer show it? ---------- */

  const SOFTWARE = /swiftshader|llvmpipe|softpipe|lavapipe|software|basic render|\bwarp\b/i;

  // What the app does with each answer. "flat" is the normal reader, which always works.
  const ACTION = {
    ok: 'use-3d',
    'no-webgl2': 'flat', // no usable driver, a blocked driver, a virtual machine, or graphics turned off
    software: 'flat-offer-anyway', // the processor would have to draw everything
    slow: 'flat-offer-anyway', // a real chip, but about as slow as the processor
    limits: 'flat', // cannot hold a page picture
    blocked: 'flat-retry-later', // Chromium refuses for 2 minutes after two resets
    lost: 'flat-retry-later', // the chip was reset during the test
  };

  /** Time in ms for one million pixels of a shader about as heavy as lit paper. */
  function probeSpeed(gl) {
    const shader = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const prog = gl.createProgram();
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, '#version 300 es\nvoid main(){gl_Position=vec4(vec2(gl_VertexID%2,gl_VertexID/2)*4.-1.,0,1);}'));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float;out vec4 c;uniform float k;void main(){vec3 v=gl_FragCoord.xyz*.01+k;for(int i=0;i<16;i++)v=abs(sin(v.yzx*1.3+v.zxy))/(dot(v,v)+.7);c=vec4(v,1);}'));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    const k = gl.getUniformLocation(prog, 'k');
    const size = 512;
    gl.bindRenderbuffer(gl.RENDERBUFFER, gl.createRenderbuffer());
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, size, size);
    gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, gl.getParameter(gl.RENDERBUFFER_BINDING));
    gl.viewport(0, 0, size, size);
    const px = new Uint8Array(4);
    const run = (n) => {
      const t = performance.now();
      for (let i = 0; i < n; i++) { gl.uniform1f(k, i); gl.drawArrays(gl.TRIANGLES, 0, 3); }
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); // waits until the chip is done
      return (performance.now() - t) / (n * size * size / 1e6);
    };
    run(1); // compiles the shader and wakes the chip up
    return Math.min(run(2), run(4));
  }

  // Limits in ms per million pixels. Estimated from chip data sheets, not measured on real laptops:
  // the governor corrects a wrong guess after two page turns.
  const SPEED = { fast: 0.8, normal: 4, slow: 20 };

  /**
   * Returns { ok, reason, tier, action, info }. tier: 0 = no 3D, 1 = weak, 2 = normal laptop, 3 = fast.
   * Takes a few ms and frees its test canvas again. Call it when 3D is switched on, not when the app starts.
   */
  function check3d({ document: doc = document, allowSoftware = false, speed } = {}) {
    const info = { renderer: '', message: '', maxTexture: 0, msPerMegapixel: null };
    const answer = (reason, tier) => ({ ok: tier > 0, reason, tier, action: tier > 0 ? 'use-3d' : ACTION[reason], info });
    const open = (strict) => {
      const canvas = doc.createElement('canvas');
      canvas.width = canvas.height = 1;
      canvas.addEventListener('webglcontextcreationerror', (e) => { info.message = e.statusMessage || ''; });
      try {
        return canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: strict, powerPreference: 'low-power', antialias: false, depth: false });
      } catch { return null; }
    };
    let gl = open(true);
    let software = false;
    if (!gl) { gl = open(false); software = !!gl; }
    if (!gl) return answer(/was blocked/i.test(info.message) ? 'blocked' : 'no-webgl2', 0);
    const lose = gl.getExtension('WEBGL_lose_context');
    try {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      info.renderer = String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
      info.maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 0;
      software = software || SOFTWARE.test(info.renderer);
      if (software && !allowSoftware) return answer('software', 0);
      if (!gl.isContextLost() && info.maxTexture < 4096) return answer('limits', 0);
      info.msPerMegapixel = typeof speed === 'number' ? speed : probeSpeed(gl);
      if (gl.isContextLost()) return answer('lost', 0);
      if (software) return answer('software', 1);
      const ms = info.msPerMegapixel;
      if (ms > SPEED.slow && !allowSoftware) return answer('slow', 0);
      return answer('ok', ms <= SPEED.fast ? 3 : ms <= SPEED.normal ? 2 : 1);
    } finally {
      if (lose && !gl.isContextLost()) lose.loseContext(); // only 16 can be open at once
    }
  }

  /* ---------- quality ---------- */

  // From best to lightest. dpr and megapixels cap the picture while something moves, still the same for
  // the one frame that is drawn when everything has come to rest. The smaller cap wins. shadow is the
  // size of the shadow map (0 = a painted shadow instead).
  const LEVELS = [
    { name: 'high', dpr: 2, megapixels: 6, still: { dpr: 2, megapixels: 6 }, shadow: 2048, anisotropy: 8 },
    { name: 'normal', dpr: 1.5, megapixels: 3.5, still: { dpr: 2, megapixels: 6 }, shadow: 1024, anisotropy: 8 },
    { name: 'light', dpr: 1.25, megapixels: 2, still: { dpr: 1.5, megapixels: 3.5 }, shadow: 1024, anisotropy: 4 },
    { name: 'lightest', dpr: 1, megapixels: 1.3, still: { dpr: 1, megapixels: 2 }, shadow: 0, anisotropy: 4 },
  ];

  /** The level to begin with. While the AI is writing it uses the same chip, so begin lighter. */
  function startQuality(tier, { onBattery = false, aiBusy = false, remembered = null } = {}) {
    let level = Math.max(0, 3 - tier);
    if (onBattery || aiBusy) level += 1;
    if (Number.isInteger(remembered)) level = Math.max(level, remembered);
    return Math.min(LEVELS.length - 1, level);
  }

  /** Pixel ratio for a view of w x h CSS pixels: never above the screen's own, never above the level's caps. */
  function pixelRatioFor(level, w, h, screenRatio, moving = true) {
    const cap = moving ? level : level.still;
    const byPixels = Math.sqrt((cap.megapixels * 1e6) / Math.max(1, w * h));
    return Math.max(0.5, Math.min(screenRatio, cap.dpr, byPixels));
  }

  const median = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };

  /** Time between two frames of an idle page, in ms (16.7 at 60 Hz, 33 on a 4K screen at 30 Hz). */
  function measureRefresh(requestFrame = requestAnimationFrame, frames = 10) {
    return new Promise((done) => {
      const gaps = []; let last = null;
      const tick = (t) => {
        if (last !== null) gaps.push(t - last);
        last = t;
        if (gaps.length < frames) requestFrame(tick); else done(median(gaps));
      };
      requestFrame(tick);
    });
  }

  /**
   * Watches the page turns and lowers the quality when they are slow. Changes happen only in end(),
   * when the page has landed, so nothing visibly jumps. It never goes back up while the user reads,
   * with one exception: if two steps down did not make turns faster, the picture is not the problem
   * (a busy processor, a slow screen), so it returns to where it began and stays there.
   *   begin() before a movement, frame(time) in every frame of it, end() after it.
   */
  function createGovernor({ levels = LEVELS, start = 1, refreshMs = 16.7, apply = () => {}, onTooSlow = () => {} } = {}) {
    const g = { level: start, locked: false, history: [] };
    const limit = Math.max(24, refreshMs * 1.45); // under about 42 frames per second on a 60 Hz screen
    let last = null; let gaps = []; let slowTurns = 0; let slowAtBottom = 0; let before = 0; let failed = 0; let stepped = false;
    const set = (level) => { g.level = level; apply(levels[level], level); };

    g.begin = () => { last = null; gaps = []; };
    g.frame = (time) => {
      if (last !== null) gaps.push(Math.min(250, time - last)); // the first gap includes the idle time before
      last = time;
    };
    g.end = () => {
      if (gaps.length < 6) return null; // too short to judge
      const mid = median(gaps);
      gaps = [];
      g.history.push(mid);
      if (g.history.length > 50) g.history.shift();
      if (g.locked) return mid;
      if (stepped) { // did the last step help?
        stepped = false;
        failed = mid > before * 0.88 ? failed + 1 : 0;
        if (failed >= 2) { g.locked = true; if (g.level !== start) set(start); return mid; }
      }
      if (mid <= limit) { slowTurns = 0; slowAtBottom = 0; return mid; }
      slowTurns += 1;
      const verySlow = mid > limit * 2;
      if (slowTurns < 2 && !verySlow) return mid;
      slowTurns = 0;
      if (g.level < levels.length - 1) {
        before = mid; stepped = true;
        set(Math.min(levels.length - 1, g.level + (verySlow ? 2 : 1)));
      } else if (verySlow && ++slowAtBottom === 2) onTooSlow(mid);
      return mid;
    };
    return g;
  }

  /* ---------- drawing only when needed ---------- */

  /**
   * draw(time, moving) runs only after invalidate() or while an animation runs. Nothing is scheduled when
   * the book lies still or the window is hidden, so the graphics chip can sleep. When the last animation
   * has ended, one more frame follows after settleMs with moving = false: the chance to draw it sharper.
   *   animate(step): step(seconds, time) in every frame until it returns false. Returns a stop function.
   */
  function createLoop({ draw, settleMs = 120, document: doc = document, requestFrame = (f) => requestAnimationFrame(f), cancelFrame = (id) => cancelAnimationFrame(id) }) {
    const steps = new Set();
    let id = null; let last = null; let dirty = false; let closed = false; let settle = null; let wasMoving = false;
    const loop = { frames: 0 };
    const schedule = () => { if (id === null && !closed && !doc.hidden && (dirty || steps.size)) id = requestFrame(tick); };
    loop.invalidate = () => { dirty = true; schedule(); };
    function tick(time) {
      id = null;
      clearTimeout(settle); settle = null;
      const moving = steps.size > 0;
      // a long pause must not make a page jump: one frame never counts for more than 50 ms
      const dt = last === null ? 1 / 60 : Math.min(0.05, (time - last) / 1000);
      last = moving ? time : null;
      for (const s of [...steps]) if (s(dt, time) === false) steps.delete(s);
      dirty = false;
      loop.frames += 1;
      wasMoving = moving;
      draw(time, moving);
      schedule();
      if (id === null && wasMoving && !closed) { last = null; settle = setTimeout(loop.invalidate, settleMs); }
    }
    const onVisible = () => {
      if (doc.hidden) { if (id !== null) cancelFrame(id); id = null; last = null; } else loop.invalidate();
    };
    doc.addEventListener('visibilitychange', onVisible);
    loop.animate = (step) => { steps.add(step); schedule(); return () => steps.delete(step); };
    loop.idle = () => id === null && settle === null;
    loop.close = () => { closed = true; steps.clear(); clearTimeout(settle); if (id !== null) cancelFrame(id); id = null; doc.removeEventListener('visibilitychange', onVisible); };
    return loop;
  }

  /**
   * One upload per frame, and none while a page is turning unless that turn needs it (urgent).
   * job() does the upload, for example () => renderer.initTexture(texture).
   */
  function createUploads({ moving = () => false, requestFrame = (f) => requestAnimationFrame(f), onDone = () => {} } = {}) {
    let queue = []; let waiting = false;
    const next = () => {
      waiting = false;
      const urgent = queue.findIndex((q) => q.urgent);
      const i = urgent >= 0 ? urgent : moving() ? -1 : 0;
      const item = i >= 0 ? queue.splice(i, 1)[0] : null;
      if (item) { item.job(); onDone(item.key); }
      schedule();
    };
    const schedule = () => { if (!waiting && queue.length) { waiting = true; requestFrame(next); } };
    return {
      add(key, job, { urgent = false } = {}) { queue = queue.filter((q) => q.key !== key); queue.push({ key, job, urgent }); schedule(); },
      drop(key) { queue = queue.filter((q) => q.key !== key); },
      clear() { queue = []; },
      get size() { return queue.length; },
    };
  }

  /* ---------- when the chip drops the picture ---------- */

  /**
   * onLost(): show the flat page at once. onRestored(): the chip is back; draw the page pictures again,
   * then 3D may return. onGiveUp(why): stay flat until the user asks again.
   * Chromium blocks 3D for 2 minutes after two real losses, so two losses in that time end the session.
   */
  function watchContext(canvas, { onLost = () => {}, onRestored = () => {}, onGiveUp = () => {}, waitMs = 5000, windowMs = 120000, now = () => Date.now() } = {}) {
    let losses = []; let timer = null; let done = false;
    const giveUp = (why) => { stop(); onGiveUp(why); };
    const lost = (e) => {
      e.preventDefault(); // without this Chromium never gives the picture back
      losses = losses.filter((t) => now() - t < windowMs);
      losses.push(now());
      onLost(losses.length);
      if (done) return;
      if (losses.length >= 2) { giveUp('lost-twice'); return; }
      timer = setTimeout(() => giveUp('not-restored'), waitMs);
    };
    const restored = () => { clearTimeout(timer); onRestored(); };
    function stop() {
      done = true;
      clearTimeout(timer);
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', restored);
    }
    canvas.addEventListener('webglcontextlost', lost);
    canvas.addEventListener('webglcontextrestored', restored);
    return stop;
  }

  /* ---------- giving the memory back ---------- */

  /**
   * Frees everything below an object: geometries, materials, every texture in them (also in shader
   * uniforms), shadow maps, instance and bone data, page bitmaps. Things in keep stay, a kept material
   * with all its textures.
   */
  function disposeTree(root, { keep = [], closeImages = true } = {}) {
    const kept = new Set(keep);
    const found = { geometries: new Set(), materials: new Set(), textures: new Set(), objects: new Set() };
    const material = (m) => {
      if (!m || found.materials.has(m)) return;
      found.materials.add(m);
      const values = [...Object.values(m), ...Object.values(m.uniforms || {}).flatMap((u) => (u ? u.value : null))];
      for (const v of values) {
        if (!v || !(v.isTexture || v.isRenderTarget)) continue;
        if (kept.has(m)) kept.add(v);
        texture(v);
      }
    };
    const texture = (v) => { if (v && v.isTexture) found.textures.add(v); else if (v && v.isRenderTarget) found.objects.add(v); };
    root.traverse((o) => {
      if (o.geometry) found.geometries.add(o.geometry);
      for (const m of [o.material, o.customDepthMaterial, o.customDistanceMaterial]) (Array.isArray(m) ? m : [m]).forEach(material);
      if (o.isScene) { texture(o.background); texture(o.environment); }
      if (o.skeleton) o.skeleton.dispose();
      // since r186 every object has dispose(); it frees shadow maps and instance data, not geometry or materials
      if (typeof o.dispose === 'function') found.objects.add(o);
    });
    const counts = {};
    for (const [name, set] of Object.entries(found)) {
      counts[name] = 0;
      for (const x of set) {
        if (kept.has(x)) continue;
        x.dispose();
        counts[name] += 1;
        const img = closeImages && x.isTexture && x.image;
        if (img && typeof img.close === 'function') img.close(); // an ImageBitmap holds the full page in memory
      }
    }
    root.clear();
    return counts;
  }

  /** Ends a renderer for good: stops its loop, frees the chip's memory now instead of at some later clean-up. */
  function closeRenderer(renderer) {
    renderer.setAnimationLoop(null);
    renderer.dispose();
    renderer.forceContextLoss();
    const c = renderer.domElement;
    if (c.remove) c.remove();
    c.width = c.height = 0;
  }

  return { check3d, probeSpeed, LEVELS, startQuality, pixelRatioFor, measureRefresh, createGovernor, createLoop, createUploads, watchContext, disposeTree, closeRenderer };
}));
