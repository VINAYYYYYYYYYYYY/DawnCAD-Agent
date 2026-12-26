(() => {
  const prefersReduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* Mobile nav disclosure */
  const toggleBtn = document.querySelector('.nav-toggle');
  const drawer = document.getElementById('nav-drawer');
  if (toggleBtn && drawer) {
    toggleBtn.addEventListener('click', () => {
      const open = toggleBtn.getAttribute('aria-expanded') === 'true';
      toggleBtn.setAttribute('aria-expanded', String(!open));
      drawer.hidden = open;
    });
    drawer.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => {
        toggleBtn.setAttribute('aria-expanded', 'false');
        drawer.hidden = true;
      });
    });
  }

  /* Copyable shell commands */
  document.querySelectorAll('[data-copy-target]').forEach((btn) => {
    const targetId = btn.getAttribute('data-copy-target');
    const codeEl = targetId ? document.getElementById(targetId) : null;
    const explicitVal = btn.getAttribute('data-copy-value');
    if (!codeEl && !explicitVal) return;
    let timer = null;
    btn.addEventListener('click', async () => {
      const text = (explicitVal || codeEl.textContent).trim().replace(/^\$\s*/, '');
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = 'Copied';
      } catch {
        if (codeEl) {
          const range = document.createRange();
          range.selectNodeContents(codeEl);
          const sel = window.getSelection();
          if (sel) {
            sel.removeAllRanges();
            sel.addRange(range);
          }
        }
        btn.textContent = 'Selected';
      }
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        btn.textContent = 'Copy';
      }, 1800);
    });
  });

  /* Accessible switcher tabs (CalculiX recovery / FreeCAD repair) */
  document.querySelectorAll('[data-switch]').forEach((root) => {
    const tabs = Array.from(root.querySelectorAll('[role="tab"]'));
    const panels = Array.from(root.querySelectorAll('[role="tabpanel"]'));
    if (!tabs.length) return;

    const activate = (nextTab, focusTab) => {
      tabs.forEach((t) => {
        const active = t === nextTab;
        t.setAttribute('aria-selected', String(active));
        t.tabIndex = active ? 0 : -1;
      });
      const targetId = nextTab.getAttribute('aria-controls');
      panels.forEach((p) => {
        p.hidden = p.id !== targetId;
      });
      if (focusTab) nextTab.focus();
    };

    tabs.forEach((tab, idx) => {
      tab.addEventListener('click', () => activate(tab, false));
      tab.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          activate(tabs[(idx + 1) % tabs.length], true);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          activate(tabs[(idx - 1 + tabs.length) % tabs.length], true);
        } else if (e.key === 'Home') {
          e.preventDefault();
          activate(tabs[0], true);
        } else if (e.key === 'End') {
          e.preventDefault();
          activate(tabs[tabs.length - 1], true);
        }
      });
    });
  });

  /* Cobalt 8x16 generated ASCII solver streamline field:
     Continuous left-to-right raw-to-resolved streamlines with a feathered pocket around text,
     AA-compliant telemetry labels (--color-accent-deep, >6:1 contrast),
     hover/focus/toggle/off-screen pause on animated hero, composed static still on graphite band. */
  const RAMP = ' .:-=+*#%@';
  const STREAM_LABELS = [
    { rowFrac: 0.14, text: 'STEP 60x45x40' },
    { rowFrac: 0.34, text: 'gmsh C3D10 1731' },
    { rowFrac: 0.62, text: 'ccx 14.04 MPa' },
    { rowFrac: 0.84, text: 'SF 19.66 pass' }
  ];

  const readToken = (name, fallback) => {
    const val = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return val || fallback;
  };

  const initField = (canvas) => {
    const host = canvas.parentElement;
    if (!host) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const isGraphite = canvas.getAttribute('data-ascii-field') === 'graphite';
    const isStatic = canvas.getAttribute('data-ascii-static') === 'true';
    const pauseBtn = host.querySelector('[data-loop-toggle]');
    const cellW = 8;
    const cellH = 16;

    const state = {
      seen: true,
      held: isStatic || prefersReduced(),
      hover: false,
      focus: false,
      pointerX: -999,
      pointerY: -999,
      width: 0,
      height: 0,
      t: 0,
      lastFrame: 0,
      rafId: 0
    };

    const getPalette = () => {
      if (isGraphite) {
        return {
          glyphs: [
            readToken('--color-graphite-glyph-1', '#343c4d'),
            readToken('--color-graphite-glyph-2', '#475572'),
            readToken('--color-graphite-glyph-3', '#5c75a8'),
            readToken('--color-accent-2', '#89aef5')
          ],
          label: readToken('--color-accent-2', '#89aef5')
        };
      }
      return {
        glyphs: [
          readToken('--color-glyph-1', '#d9e0ec'),
          readToken('--color-glyph-2', '#becae0'),
          readToken('--color-glyph-3', '#93acd6'),
          readToken('--color-glyph-4', '#6b8fc9'),
          readToken('--color-accent-deep', '#2f5ac4')
        ],
        label: readToken('--color-accent-deep', '#2f5ac4')
      };
    };

    const resize = () => {
      const rect = host.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      state.width = Math.max(1, Math.floor(rect.width));
      state.height = Math.max(1, Math.floor(rect.height));
      canvas.width = Math.floor(state.width * dpr);
      canvas.height = Math.floor(state.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw(state.t);
    };

    const rectDistance = (x, y, box) => {
      const dx = Math.max(box.left - x, 0, x - box.right);
      const dy = Math.max(box.top - y, 0, y - box.bottom);
      return Math.sqrt(dx * dx + dy * dy);
    };

    const draw = (timeSec) => {
      const w = state.width;
      const h = state.height;
      if (!w || !h) return;

      ctx.clearRect(0, 0, w, h);
      const { glyphs: palette, label: labelInk } = getPalette();
      ctx.font = '400 12px "JetBrains Mono", ui-monospace, monospace';
      ctx.textBaseline = 'top';

      const cols = Math.floor(w / cellW);
      const rows = Math.floor((h - 8) / cellH);
      const wide = w > 960;

      const hostRect = host.getBoundingClientRect();
      const copyEl = !isGraphite ? host.querySelector('.hero__copy') : host.querySelector('.head-split--graphite');
      const visualEl = !isGraphite ? host.querySelector('.hero__visual') : null;

      let pocket = null;
      if (copyEl) {
        const cr = copyEl.getBoundingClientRect();
        pocket = {
          left: cr.left - hostRect.left - 18,
          right: cr.right - hostRect.left + 22,
          top: cr.top - hostRect.top - 16,
          bottom: cr.bottom - hostRect.top + 18
        };
      }

      for (let r = 0; r < rows; r++) {
        const y = r * cellH;
        const ny = r / Math.max(1, rows);

        /* Continuous left-to-right solver streamlines */
        const band =
          Math.exp(-Math.pow((ny - 0.11) * 14, 2)) +
          Math.exp(-Math.pow((ny - 0.33) * 13, 2)) +
          Math.exp(-Math.pow((ny - 0.64) * 13, 2)) +
          Math.exp(-Math.pow((ny - 0.89) * 14, 2));

        for (let c = 0; c < cols; c++) {
          const x = c * cellW;
          const nx = c / Math.max(1, cols);

          /* Soft-feathered reading pocket tightly around copy (no razor vertical cliff) */
          let mask = 1;
          if (pocket) {
            if (isGraphite) {
              if (y >= pocket.top && y <= pocket.bottom) continue;
            } else {
              const dist = rectDistance(x + cellW * 0.5, y + cellH * 0.5, pocket);
              if (dist < 4) continue;
              if (dist < 56) {
                const u = (dist - 4) / 52;
                mask = u * u * (3 - 2 * u);
              }
            }
          }

          const wave =
            0.5 +
            0.32 * Math.sin(nx * 9.5 - timeSec * 0.65 + ny * 3.8) +
            0.18 * Math.cos(ny * 11.5 + timeSec * 0.35 - nx * 4.5);

          /* Smooth raw-left to resolved-right density ramp */
          const flowRamp = isGraphite ? 0.78 : (0.42 + 0.58 * nx);
          let v = (band * 0.74 + wave * 0.34) * flowRamp * mask;

          if (!isStatic && state.pointerX >= 0 && state.pointerY >= 0) {
            const dx = x - state.pointerX;
            const dy = y - state.pointerY;
            const distSq = dx * dx + dy * dy;
            if (distSq < 22500) {
              v += (1 - Math.sqrt(distSq) / 150) * 0.32 * mask;
            }
          }

          if (v < 0.25) continue;

          const clamped = Math.min(0.999, Math.max(0, (v - 0.25) / 0.75));
          const charIdx = Math.min(RAMP.length - 1, Math.max(1, Math.floor(clamped * (RAMP.length - 1))));
          const colorIdx = Math.min(palette.length - 1, Math.floor(clamped * palette.length));

          ctx.fillStyle = palette[colorIdx];
          ctx.fillText(RAMP[charIdx], x, y);
        }
      }

      /* AA-compliant (>6:1) telemetry markers embedded inline along open streamlines */
      if (!isGraphite && wide && visualEl) {
        const vr = visualEl.getBoundingClientRect();
        const rightMarginStart = Math.ceil((vr.right - hostRect.left + 24) / cellW) * cellW;
        const rightSpace = w - rightMarginStart;
        ctx.fillStyle = labelInk;
        if (rightSpace > 184) {
          STREAM_LABELS.forEach((lbl) => {
            const r = Math.floor(rows * lbl.rowFrac);
            const y = r * cellH;
            const x = rightMarginStart;
            ctx.clearRect(x - 4, y, lbl.text.length * cellW + 8, cellH);
            ctx.fillText(lbl.text, x, y);
          });
        } else {
          const topX = Math.ceil((vr.left - hostRect.left) / cellW) * cellW;
          const topY = Math.max(cellH, Math.floor((vr.top - hostRect.top - cellH * 2) / cellH) * cellH);
          const botY = Math.min((rows - 2) * cellH, Math.ceil((vr.bottom - hostRect.top + cellH) / cellH) * cellH);
          if (vr.top - hostRect.top > cellH * 2.2) {
            const t1 = 'STEP 60x45x40  gmsh C3D10 1731';
            ctx.clearRect(topX - 4, topY, t1.length * cellW + 8, cellH);
            ctx.fillText(t1, topX, topY);
          }
          if (h - (vr.bottom - hostRect.top) > cellH * 2.2) {
            const t2 = 'ccx 14.04 MPa  SF 19.66 pass';
            ctx.clearRect(topX - 4, botY, t2.length * cellW + 8, cellH);
            ctx.fillText(t2, topX, botY);
          }
        }
      }
    };

    const shouldRun = () => !isStatic && state.seen && !state.held && !state.hover && !state.focus && !prefersReduced();

    const tick = (now) => {
      state.rafId = 0;
      if (!shouldRun()) return;
      if (now - state.lastFrame >= 42) {
        state.lastFrame = now;
        state.t += 0.042;
        draw(state.t);
      }
      state.rafId = window.requestAnimationFrame(tick);
    };

    const sync = () => {
      const running = shouldRun();
      host.classList.toggle('is-running', running);
      if (pauseBtn) {
        pauseBtn.textContent = state.held ? 'Play field' : 'Pause field';
        pauseBtn.setAttribute('aria-pressed', String(state.held));
      }
      if (running && !state.rafId) {
        state.rafId = window.requestAnimationFrame(tick);
      } else if (!running && state.rafId) {
        window.cancelAnimationFrame(state.rafId);
        state.rafId = 0;
      }
    };

    if (!isStatic) {
      if (pauseBtn) {
        pauseBtn.addEventListener('click', () => {
          state.held = !state.held;
          sync();
        });
      }

      host.addEventListener('pointerenter', () => {
        state.hover = true;
        sync();
      });

      host.addEventListener('pointermove', (e) => {
        const rect = host.getBoundingClientRect();
        state.pointerX = e.clientX - rect.left;
        state.pointerY = e.clientY - rect.top;
        draw(state.t);
      }, { passive: true });

      host.addEventListener('pointerleave', () => {
        state.pointerX = -999;
        state.pointerY = -999;
        state.hover = false;
        sync();
      });

      host.addEventListener('focusin', () => { state.focus = true; sync(); });
      host.addEventListener('focusout', () => { state.focus = false; sync(); });

      if ('IntersectionObserver' in window) {
        new IntersectionObserver((entries) => {
          state.seen = entries[0]?.isIntersecting ?? true;
          sync();
        }).observe(host);
      }
    }

    window.addEventListener('resize', resize, { passive: true });
    window.addEventListener('load', resize, { once: true });
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(resize);
    }
    resize();
    sync();
  };

  document.querySelectorAll('[data-ascii-field]').forEach(initField);
})();
