/* Charts by hand on <canvas>, devicePixelRatio aware. No library. */
(function () {
  'use strict';
  var GREEN = '#00d35a', RED = '#ff453a', BLUE = '#0a84ff', ORANGE = '#ff9f0a';
  var FONT = '-apple-system, "SF Pro Text", "Helvetica Neue", Arial, sans-serif';
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function fit(canvas) {
    var r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    var w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx: ctx, w: w, h: h };
  }
  function ease(t) { return 1 - Math.pow(1 - t, 3); }

  /* ---- small formatters for the tap callout (Europe/Bucharest, like the rest of the app) ---- */
  var TZ = 'Europe/Bucharest';
  function fUsd(v) { return '$' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function fSgn(v) { return (v >= 0 ? '+' : '-') + '$' + Math.abs(v).toFixed(2); }
  function fPct(v) { return (v >= 0 ? '+' : '') + v.toFixed(2) + '%'; }
  function fPx(v) {
    if (v == null || !isFinite(v)) return null;
    if (v >= 1) return '$' + v.toFixed(2);
    if (v >= 0.01) return '$' + v.toFixed(4);
    var s = v.toPrecision(4); if (/e-/.test(s)) s = v.toFixed(10).replace(/0+$/, '');
    return '$' + s;
  }
  function clock(ms) { return new Date(ms).toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }); }
  function dayOf(ms) { return new Date(ms).toLocaleDateString('en-CA', { timeZone: TZ }); }
  function dateLbl(ms) { return new Date(ms).toLocaleDateString('en-GB', { timeZone: TZ, day: 'numeric', month: 'short' }); }
  function valAt(pts, t) {            // balance at time t, straight line between the two samples around it
    if (t <= pts[0][0]) return pts[0][1];
    for (var i = 1; i < pts.length; i++) if (pts[i][0] >= t) {
      var a = pts[i - 1], b = pts[i], d = b[0] - a[0]; return d > 0 ? a[1] + (b[1] - a[1]) * (t - a[0]) / d : b[1];
    }
    return pts[pts.length - 1][1];
  }
  function nearest(pts, t) { var j = 0; for (var i = 0; i < pts.length; i++) if (Math.abs(pts[i][0] - t) < Math.abs(pts[j][0] - t)) j = i; return j; }
  /* "Bought BTC · COPY from 5YRg…Uzij (slingoor)" -> something a person can read */
  function readMark(m, price) {
    var title = String(m.label || ''), parts = title.split(' · '), head = parts[0] || (m.kind === 'bought' ? 'Bought' : 'Sold');
    var who = /\(([^()]+)\)\s*$/.exec(title) || /\(([^()]+)\)\s*$/.exec(m.subtitle || '');
    var amt = String(m.value || '').split(' · ')[0];
    var px = fPx(price != null ? price : m.price);
    var out = { head: head, lines: [], color: m.kind === 'bought' ? BLUE : (m.kind === 'sold' ? GREEN : RED), arrow: m.kind === 'bought' ? '\u25B2 ' : '\u25BC ' };
    if (m.kind === 'bought') {
      out.lines.push([who ? 'Copied from ' + who[1] : (m.subtitle || '').replace(/ · \d\d:\d\d$/, ''), null]);
      out.lines.push([amt + ' in' + (px ? ' at ' + px : ''), null]);
    } else {
      var sub = String(m.subtitle || ''), sm = /sold (\d+)%/.exec(sub);
      out.lines.push([who ? 'Copy of ' + who[1] + (sm ? ' · sold ' + sm[1] + '%' : '') : sub, null]);
      out.lines.push([String(m.value || '') + (px ? ' · at ' + px : ''), m.kind === 'stopped' || /^-/.test(amt) ? RED : GREEN]);
    }
    return out;
  }

  /* ---- balance line: green line, gradient under it, dashed start line, marks above the line ---- */
  function LineChart(canvas) {
    this.c = canvas; this.data = { points: [], marks: [], start: null }; this.prevLast = null; this.anim = 1; this.raf = 0;
    this.span = null; this.endT = null;      // zoom window (ms); null = whole range, endT null = follows the newest point
    this.sel = null; this.resetHit = null; this.ptrs = {}; this.g = null; this.lastTap = null; this.active = false;
    var self = this;
    if (window.ResizeObserver) new ResizeObserver(function () { self.draw(); }).observe(canvas);
    this.bind();
  }
  LineChart.prototype.set = function (d) {
    var pts = d.points || [], old = this.data.points || [];
    if (pts.length > old.length && old.length > 1 && !reduce) {
      this.prevLast = old[old.length - 1]; this.anim = 0; this.t0 = performance.now(); this.tick();
    }
    this.data = { points: pts, marks: d.marks || [], start: d.start };
    this.draw();
  };
  LineChart.prototype.tick = function () {
    var self = this; cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(function () {
      self.anim = Math.min(1, (performance.now() - self.t0) / 250); self.draw();
      if (self.anim < 1) self.tick();
    });
  };
  LineChart.prototype.reset = function () { this.span = null; this.endT = null; this.sel = null; this.draw(); };
  LineChart.prototype.draw = function () {
    var f = fit(this.c), ctx = f.ctx, W = f.w, H = f.h;
    ctx.clearRect(0, 0, W, H);
    var pts = (this.data.points || []).map(function (p) { return [new Date(p[0]).getTime(), +p[1]]; }).filter(function (p) { return isFinite(p[0]) && isFinite(p[1]); });
    this.geom = null; this.resetHit = null;
    if (pts.length < 2) return;
    var padL = 16, padR = 16, padT = (this.data.marks || []).length ? 58 : 28, padB = 18;
    var t0 = pts[0][0], t1 = pts[pts.length - 1][0]; if (t1 === t0) t1 = t0 + 1;
    var full = t1 - t0, vt0 = t0, vt1 = t1, zoomed = false;
    if (this.span != null) {
      var span = Math.min(full, Math.max(this.span, Math.min(full, Math.max(full / 80, 5000))));
      if (span < full * 0.999) { zoomed = true; vt1 = this.endT == null ? t1 : Math.min(Math.max(this.endT, t0 + span), t1); vt0 = vt1 - span; }
    }
    var lo = Infinity, hi = -Infinity, start = this.data.start;
    if (zoomed) { var ea = valAt(pts, vt0), eb = valAt(pts, vt1); lo = Math.min(ea, eb); hi = Math.max(ea, eb); }
    pts.forEach(function (p) { if (!zoomed || (p[0] >= vt0 && p[0] <= vt1)) { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); } });
    // Scale to the data only. Including a far night-start line flattens small moves.
    if (!(hi > lo)) { var m = Math.max(Math.abs(hi) * 0.01, 0.05); lo -= m; hi += m; }
    else {
      var pad = Math.max((hi - lo) * 0.12, Math.abs(hi) * 0.0005, 0.02);
      lo -= pad; hi += pad;
    }
    var X = function (t) { return padL + (t - vt0) / (vt1 - vt0) * (W - padL - padR); };
    var Y = function (v) { return padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB); };
    var xy = pts.map(function (p) { return [X(p[0]), Y(p[1])]; });
    if (this.anim < 1 && this.prevLast && xy.length > 2) {
      var a = xy[xy.length - 2], b = xy[xy.length - 1], e = ease(this.anim);
      xy[xy.length - 1] = [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e];
    }
    // dashed start line
    if (start != null) {
      var yStart = Y(start);
      if (yStart >= 0 && yStart <= H) {
        ctx.save(); ctx.setLineDash([4, 5]); ctx.strokeStyle = 'rgba(235,235,245,0.3)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(0, yStart); ctx.lineTo(W, yStart); ctx.stroke(); ctx.restore();
      }
    }
    // gradient under the line
    var g = ctx.createLinearGradient(0, padT, 0, H);
    g.addColorStop(0, 'rgba(0,211,90,0.28)'); g.addColorStop(1, 'rgba(0,211,90,0)');
    ctx.beginPath(); ctx.moveTo(xy[0][0], H); xy.forEach(function (p) { ctx.lineTo(p[0], p[1]); });
    ctx.lineTo(xy[xy.length - 1][0], H); ctx.closePath(); ctx.fillStyle = g; ctx.fill();
    // the line
    ctx.beginPath(); xy.forEach(function (p, i) { i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); });
    ctx.strokeStyle = GREEN; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
    var last = xy[xy.length - 1]; ctx.beginPath(); ctx.arc(last[0], last[1], 4, 0, 6.2832); ctx.fillStyle = GREEN; ctx.fill();
    this.geom = { X: X, Y: Y, pts: pts, vt0: vt0, vt1: vt1, t0: t0, t1: t1, padL: padL, padR: padR, padT: padT, padB: padB, W: W, H: H, zoomed: zoomed };
    this.marks(ctx, W, xy, pts, vt0, vt1, X, Y, zoomed);
    this.callout(ctx, this.geom);
    if (zoomed) this.pill(ctx, W);
  };
  function markText(m) {
    var v = (m.value || '').split(' · ')[0];
    if (m.kind === 'bought') return { t: m.label || 'Bought', c: BLUE };
    if (m.kind === 'sold') return { t: v || m.label, c: GREEN };
    var pct = ((m.subtitle || '').match(/-\d+(?:\.\d+)?%/) || [''])[0];
    return { t: (pct ? pct + ' · ' : '') + (v || m.label), c: RED };
  }
  LineChart.prototype.marks = function (ctx, W, xy, pts, t0, t1, X, Y, zoomed) {
    var all = this.data.marks || [];
    var marks = (zoomed ? all.filter(function (m) { var t = new Date(m.ts).getTime(); return t >= t0 && t <= t1; }) : all).slice(-8), placed = [];
    ctx.font = '600 11px ' + FONT; ctx.textBaseline = 'middle';
    marks.forEach(function (m) {
      var t = new Date(m.ts).getTime(); if (!isFinite(t) || t < t0 || t > t1) return;
      var j = 0; for (var i = 0; i < pts.length; i++) if (Math.abs(pts[i][0] - t) < Math.abs(pts[j][0] - t)) j = i;
      var tx = markText(m), w = ctx.measureText(tx.t).width + 12, x = Math.min(Math.max(X(t), w / 2 + 4), W - w / 2 - 4);
      var row = 0, y;
      for (;;) {                       // a later mark moves up a row, never overlaps
        y = xy[j][1] - 16 - row * 20;
        var hit = placed.some(function (r) { return Math.abs(r.y - y) < 18 && Math.abs(r.x - x) < (r.w + w) / 2 + 2; });
        if (!hit || row > 4) break; row++;
      }
      placed.push({ x: x, y: y, w: w });
      ctx.strokeStyle = 'rgba(235,235,245,0.3)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(X(t), xy[j][1] - 4); ctx.lineTo(X(t), y + 9); ctx.stroke();
      ctx.beginPath(); ctx.arc(X(t), xy[j][1], 3, 0, 6.2832); ctx.fillStyle = tx.c; ctx.fill();
      ctx.fillStyle = '#1c1c1e'; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x - w / 2, y - 9, w, 18, 9) : ctx.rect(x - w / 2, y - 9, w, 18); ctx.fill();
      ctx.fillStyle = tx.c; ctx.textAlign = 'center'; ctx.fillText(tx.t, x, y + 0.5);
    });
  };
  /* "Reset zoom" pill, top right, only while zoomed in */
  LineChart.prototype.pill = function (ctx, W) {
    var label = 'Reset zoom'; ctx.font = '600 11px ' + FONT; ctx.textBaseline = 'middle';
    var w = ctx.measureText(label).width + 18, x = W - w - 10, y = 6, h = 22;
    ctx.fillStyle = 'rgba(44,44,46,0.95)'; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, 11) : ctx.rect(x, y, w, h); ctx.fill();
    ctx.fillStyle = BLUE; ctx.textAlign = 'center'; ctx.fillText(label, x + w / 2, y + h / 2 + 0.5);
    this.resetHit = { x: x - 6, y: y - 6, w: w + 12, h: h + 12 };
  };
  /* Tap / hold callout: time, balance, change vs start, change vs the sample before, and any buy / sell marker nearby */
  LineChart.prototype.callout = function (ctx, g) {
    var sel = this.sel; if (!sel || !g) return;
    var pts = g.pts, j = nearest(pts, sel.t), pt = pts[j];
    if (pt[0] < g.vt0 - 1 || pt[0] > g.vt1 + 1) return;
    var px = g.X(pt[0]), py = g.Y(pt[1]), sx = g.X(sel.t), start = this.data.start;
    var items = [], self = this;
    var tm = clock(pt[0]) + (dayOf(pt[0]) === dayOf(Date.now()) ? '' : ' · ' + dateLbl(pt[0]));
    items.push({ t: tm, b: true, c: '#fff' });
    items.push({ t: 'Balance ' + fUsd(pt[1]), b: true, c: '#fff' });
    if (start != null && isFinite(start) && start > 0) { var dv = pt[1] - start; items.push({ t: fSgn(dv) + ' (' + fPct(dv / start * 100) + ') vs start', c: dv >= 0 ? GREEN : RED }); }
    if (j > 0) { var dp = pt[1] - pts[j - 1][1], mins = Math.round((pt[0] - pts[j - 1][0]) / 60000); items.push({ t: (dp >= 0 ? 'Up ' : 'Down ') + fUsd(Math.abs(dp)) + ' vs ' + (mins >= 1 ? mins + ' min earlier' : 'the point before'), c: dp >= 0 ? GREEN : RED }); }
    var near = (this.data.marks || []).filter(function (m) { var mt = new Date(m.ts).getTime(); return isFinite(mt) && Math.abs(g.X(mt) - sx) <= 16; });
    near.sort(function (a, b) { return Math.abs(g.X(new Date(a.ts).getTime()) - sx) - Math.abs(g.X(new Date(b.ts).getTime()) - sx); });
    near.slice(0, 2).forEach(function (m) {
      var r = readMark(m);
      items.push({ sep: true });
      items.push({ t: r.arrow + r.head + ' · ' + clock(new Date(m.ts).getTime()), b: true, c: r.color });
      r.lines.forEach(function (l) { if (l[0]) items.push({ t: l[0], c: l[1] || 'rgba(235,235,245,0.7)' }); });
    });
    ctx.font = '600 12px ' + FONT; var w = 0;
    items.forEach(function (it) { if (!it.sep) { ctx.font = (it.b ? '700 ' : '500 ') + '12px ' + FONT; w = Math.max(w, ctx.measureText(it.t).width); } });
    w = Math.min(w + 20, g.W - 8); var lh = 16, h = 12;
    items.forEach(function (it) { h += it.sep ? 8 : lh; });
    // crosshair + dot on the line
    ctx.strokeStyle = 'rgba(235,235,245,0.35)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(px, g.padT - 6 > 6 ? 6 : g.padT - 6); ctx.lineTo(px, g.H - g.padB + 4); ctx.stroke();
    ctx.beginPath(); ctx.arc(px, py, 5, 0, 6.2832); ctx.fillStyle = '#000'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
    var bx = Math.min(Math.max(px - w / 2, 4), g.W - w - 4), by = 8;
    if (py < by + h + 14) by = Math.max(4, g.H - g.padB - h - 2);   // the line runs under the box: move the box to the bottom
    ctx.fillStyle = 'rgba(28,28,30,0.96)'; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(bx, by, w, h, 10) : ctx.rect(bx, by, w, h); ctx.fill();
    ctx.strokeStyle = 'rgba(84,84,88,0.7)'; ctx.lineWidth = 1; ctx.stroke();
    var y = by + 12; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    items.forEach(function (it) {
      if (it.sep) { ctx.strokeStyle = 'rgba(84,84,88,0.7)'; ctx.beginPath(); ctx.moveTo(bx + 10, y - 4); ctx.lineTo(bx + w - 10, y - 4); ctx.stroke(); y += 8; return; }
      ctx.font = (it.b ? '700 ' : '500 ') + '12px ' + FONT; ctx.fillStyle = it.c || '#fff'; ctx.fillText(it.t, bx + 10, y); y += lh;
    });
  };

  /* ---- touch: pinch zoom, drag to pan when zoomed, tap / hold for the callout, double tap or the pill to reset ---- */
  LineChart.prototype.timeAt = function (x) { var g = this.geom; return g.vt0 + (x - g.padL) / (g.W - g.padL - g.padR) * (g.vt1 - g.vt0); };
  LineChart.prototype.pick = function (x) {
    var g = this.geom; if (!g) return;
    var t = Math.min(Math.max(this.timeAt(x), g.t0), g.t1), best = null, bd = 16;
    (this.data.marks || []).forEach(function (m) {
      var mt = new Date(m.ts).getTime(); if (!isFinite(mt) || mt < g.t0 || mt > g.t1) return;
      var d = Math.abs(g.X(mt) - x); if (d <= bd) { bd = d; best = mt; }
    });
    this.sel = { t: best != null ? best : t }; this.draw();
  };
  LineChart.prototype.setWindow = function (span, end) {   // span ms, end ms (the right edge of the window)
    var g = this.geom; if (!g) return; var full = g.t1 - g.t0, min = Math.min(full, Math.max(full / 80, 5000));
    span = Math.min(full, Math.max(span, min));
    if (span >= full * 0.999) { this.span = null; this.endT = null; }
    else { end = Math.min(Math.max(end, g.t0 + span), g.t1); this.span = span; this.endT = end >= g.t1 - 1 ? null : end; }
    this.draw();
  };
  LineChart.prototype.zoomAt = function (x, factor) {
    var g = this.geom; if (!g) return; var tA = this.timeAt(x), span = (g.vt1 - g.vt0) * factor, plot = g.W - g.padL - g.padR;
    var v0 = tA - (x - g.padL) / plot * span; this.setWindow(span, v0 + span);
  };
  LineChart.prototype.hideCallout = function () { if (this.sel) { this.sel = null; this.draw(); } };
  /* The chart is only live when its screen is showing and the canvas has a real on-screen box.
     A display:none ancestor on iOS can leave a large canvas as a full-screen hit target; reject those. */
  LineChart.prototype._onScreen = function () {
    var el = this.c; if (!el || !el.isConnected) return false;
    var r = el.getBoundingClientRect(); if (!(r.width > 2 && r.height > 2)) return false;
    while (el) {
      if (el.classList && el.classList.contains('screen') && !el.classList.contains('on')) return false;
      el = el.parentElement;
    }
    try {
      var st = window.getComputedStyle(this.c);
      if (st && (st.display === 'none' || st.visibility === 'hidden' || st.pointerEvents === 'none')) return false;
    } catch (_) { }
    return true;
  };
  LineChart.prototype._inside = function (e) {
    var r = this.c.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  };
  LineChart.prototype._fromChart = function (e) {
    var t = e.target;
    return t === this.c || !!(this.c.contains && t && this.c.contains(t));
  };
  LineChart.prototype.tap = function (x, y) {
    var hh = this.resetHit; if (hh && x >= hh.x && x <= hh.x + hh.w && y >= hh.y && y <= hh.y + hh.h) return this.reset();
    var now = Date.now(), lt = this.lastTap;
    if (lt && now - lt.t < 320 && Math.abs(lt.x - x) < 30) { this.lastTap = null; return this.reset(); }
    this.lastTap = { t: now, x: x };
    if (this.sel && this.geom && Math.abs(this.geom.X(this.sel.t) - x) < 10) { this.sel = null; this.draw(); } else this.pick(x);
  };
  LineChart.prototype.bind = function () {
    var c = this.c, self = this;
    c.style.touchAction = 'pan-y'; c.style.userSelect = 'none'; c.style.webkitUserSelect = 'none'; c.style.webkitTouchCallout = 'none';
    if (!window.PointerEvent) return;
    function pos(e) { var r = c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
    function two() { var ids = Object.keys(self.ptrs); return ids.length >= 2 ? [self.ptrs[ids[0]], self.ptrs[ids[1]]] : null; }
    function accept(e) { return self._onScreen() && self._fromChart(e) && self._inside(e); }
    c.addEventListener('pointerdown', function (e) {
      if (!accept(e)) return;
      var p = pos(e); self.ptrs[e.pointerId] = { x: p.x, y: p.y }; self.active = true;
      try { c.setPointerCapture(e.pointerId); } catch (_) { }
      var n = Object.keys(self.ptrs).length;
      if (self.g && self.g.hold) clearTimeout(self.g.hold);
      if (n === 1) {
        var g = self.g = { mode: 'tap', x0: p.x, y0: p.y, moved: false };
        g.hold = setTimeout(function () { if (self.g === g && g.mode === 'tap') { g.mode = 'scrub'; self.pick(g.x0); } }, 280);
      } else if (n === 2 && self.geom) {
        var t = two(), d = Math.max(10, Math.hypot(t[0].x - t[1].x, t[0].y - t[1].y));
        self.g = { mode: 'pinch', d0: d, span0: self.geom.vt1 - self.geom.vt0, midT: self.timeAt((t[0].x + t[1].x) / 2) };
      }
    });
    c.addEventListener('pointermove', function (e) {
      var q = self.ptrs[e.pointerId]; if (!q) return; var p = pos(e), dx = p.x - q.x; q.x = p.x; q.y = p.y;
      var g = self.g; if (!g || !self.geom) return;
      if (g.mode === 'tap') {
        if (Math.abs(p.x - g.x0) > 8 || Math.abs(p.y - g.y0) > 8) {
          clearTimeout(g.hold); g.moved = true;
          g.mode = (self.span != null && Math.abs(p.x - g.x0) >= Math.abs(p.y - g.y0)) ? 'pan' : 'scrub';
          if (g.mode === 'scrub') self.pick(p.x);
        }
      } else if (g.mode === 'scrub') self.pick(p.x);
      else if (g.mode === 'pan') {
        var gg = self.geom, perPx = (gg.vt1 - gg.vt0) / (gg.W - gg.padL - gg.padR);
        self.setWindow(gg.vt1 - gg.vt0, gg.vt1 - dx * perPx);
      } else if (g.mode === 'pinch') {
        var t = two(); if (!t) return;
        var d = Math.max(10, Math.hypot(t[0].x - t[1].x, t[0].y - t[1].y)), mid = (t[0].x + t[1].x) / 2, gg2 = self.geom;
        var span = g.span0 * g.d0 / d, plot = gg2.W - gg2.padL - gg2.padR, v0 = g.midT - (mid - gg2.padL) / plot * span;
        self.setWindow(span, v0 + span);
      }
    });
    function up(e) {
      var q = self.ptrs[e.pointerId]; delete self.ptrs[e.pointerId];
      var n = Object.keys(self.ptrs).length, g = self.g;
      if (n === 0) {
        self.active = false;
        if (g) { clearTimeout(g.hold); if (g.mode === 'tap' && !g.moved && e.type === 'pointerup' && q) self.tap(q.x, q.y); }
        self.g = null;
      } else if (g && g.mode === 'pinch') self.g = { mode: 'idle' };
    }
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', function (e) {       // trackpad pinch / ctrl+wheel on a computer
      if (!accept(e) || !(e.ctrlKey || e.metaKey) || !self.geom) return;
      e.preventDefault();
      self.zoomAt(pos(e).x, Math.exp(e.deltaY * 0.01));
    }, { passive: false });
    /* Dismiss the callout on a tap outside the chart. Never preventDefault — buttons and scrolling must keep working. */
    document.addEventListener('pointerdown', function (e) {
      if (!self.sel) return;
      if (accept(e)) return;
      self.hideCallout();
    });
  };

  /* ---- 1-minute candles with the dashed blue Entry line (price where the position was opened) ---- */
  function Candles(canvas) {
    this.c = canvas; this.d = null; this.lp = null; this.lm = null; var self = this;
    if (window.ResizeObserver) new ResizeObserver(function () { self.draw(); }).observe(canvas);
  }
  Candles.prototype.set = function (candles, entry) { this.d = { candles: candles || [], entry: entry }; this.draw(); };
  /* newest live price from the phone: moves the last candle (or opens the current minute's candle) */
  Candles.prototype.live = function (price, minute) { this.lp = price; this.lm = minute; this.draw(); };
  Candles.prototype.draw = function () {
    var f = fit(this.c), ctx = f.ctx, W = f.w, H = f.h; ctx.clearRect(0, 0, W, H);
    var d = this.d; if (!d) return;
    var all = d.candles.slice();
    if (this.lp != null && isFinite(this.lp) && this.lp > 0) {
      var lc = all[all.length - 1];
      if (lc && this.lm && String(lc.ts).slice(0, 16) === this.lm) all[all.length - 1] = { ts: lc.ts, open: lc.open, high: Math.max(lc.high, this.lp), low: Math.min(lc.low, this.lp), close: this.lp };
      else if (lc && this.lm) all.push({ ts: this.lm, open: lc.close, high: Math.max(lc.close, this.lp), low: Math.min(lc.close, this.lp), close: this.lp });
      else if (!lc && this.lm) all.push({ ts: this.lm, open: this.lp, high: this.lp, low: this.lp, close: this.lp });
    }
    if (all.length < 1) return;
    var cs = all.slice(-90), lo = Infinity, hi = -Infinity;
    cs.forEach(function (c) { lo = Math.min(lo, c.low); hi = Math.max(hi, c.high); });
    if (d.entry) { lo = Math.min(lo, d.entry); hi = Math.max(hi, d.entry); }
    if (hi === lo) { lo *= 0.99; hi *= 1.01; }
    var s = (hi - lo) * 0.1; lo -= s; hi += s;
    var padL = 16, padR = 56, padT = 14, padB = 16, n = cs.length;
    var step = (W - padL - padR) / Math.max(n, 8), bw = Math.max(3, Math.min(10, step * 0.62));
    var Y = function (v) { return padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB); };
    cs.forEach(function (c, i) {
      var x = padL + step * (i + 0.5), up = c.close >= c.open, col = up ? GREEN : RED;
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(x, Y(c.high)); ctx.lineTo(x, Y(c.low)); ctx.stroke();
      var y1 = Y(Math.max(c.open, c.close)), y2 = Y(Math.min(c.open, c.close));
      ctx.fillRect(x - bw / 2, y1, bw, Math.max(2, y2 - y1));
    });
    var lastC = cs[cs.length - 1].close; ctx.font = '600 11px ' + FONT; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    var yE = d.entry ? Y(d.entry) : null, yL = Y(lastC), close = yE != null && Math.abs(yE - yL) < 13;
    if (yE != null) {
      ctx.save(); ctx.setLineDash([5, 5]); ctx.strokeStyle = BLUE; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(0, yE); ctx.lineTo(W - padR + 4, yE); ctx.stroke(); ctx.restore();
      ctx.fillStyle = BLUE; ctx.fillText('Entry', W - padR + 8, yE + (close ? (yE <= yL ? -6 : 6) : 0));
    }
    ctx.fillStyle = 'rgba(235,235,245,0.6)'; ctx.fillText('last', W - padR + 8, yL + (close ? (yE <= yL ? 6 : -6) : 0));
  };

  /* ---- tiny sparkline for My Coins: price since the entry, dashed blue Entry line, live last point ---- */
  function Spark(canvas) {
    this.c = canvas; this.pts = []; this.entry = null; this.lp = null; var self = this;
    if (window.ResizeObserver) new ResizeObserver(function () { self.draw(); }).observe(canvas);
  }
  Spark.prototype.set = function (pts, entry) { this.pts = pts || []; this.entry = entry; this.draw(); };
  Spark.prototype.live = function (p) { this.lp = p; this.draw(); };
  Spark.prototype.draw = function () {
    var f = fit(this.c), ctx = f.ctx, W = f.w, H = f.h; ctx.clearRect(0, 0, W, H);
    var xs = this.pts.filter(function (v) { return isFinite(v) && v > 0; });
    if (this.lp != null && isFinite(this.lp) && this.lp > 0) xs.push(this.lp);
    if (xs.length === 1 && this.entry) xs.unshift(this.entry);
    var e = this.entry, lo = Infinity, hi = -Infinity;
    xs.forEach(function (v) { lo = Math.min(lo, v); hi = Math.max(hi, v); });
    if (e) { lo = Math.min(lo, e); hi = Math.max(hi, e); }
    if (!isFinite(lo)) return;
    if (hi === lo) { lo *= 0.98; hi *= 1.02; }
    var pad = (hi - lo) * 0.12; lo -= pad; hi += pad;
    var padL = 4, padR = 4, padT = 6, padB = 6, Y = function (v) { return padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB); };
    var X = function (i) { return padL + (xs.length < 2 ? 0 : i / (xs.length - 1)) * (W - padL - padR); };
    ctx.font = '600 9px ' + FONT; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    if (e) {
      var ye = Y(e);
      ctx.save(); ctx.setLineDash([4, 4]); ctx.strokeStyle = BLUE; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, ye); ctx.lineTo(W, ye); ctx.stroke(); ctx.restore();
      ctx.fillStyle = BLUE; ctx.fillText('Entry', 4, ye + (ye < 12 ? 8 : -7));
    }
    if (xs.length < 2) return;
    var up = xs[xs.length - 1] >= (e || xs[0]), col = up ? GREEN : RED;
    var g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, up ? 'rgba(0,211,90,0.22)' : 'rgba(255,69,58,0.22)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.beginPath(); ctx.moveTo(X(0), H); xs.forEach(function (v, i) { ctx.lineTo(X(i), Y(v)); }); ctx.lineTo(X(xs.length - 1), H); ctx.closePath(); ctx.fillStyle = g; ctx.fill();
    ctx.beginPath(); xs.forEach(function (v, i) { i ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v)); });
    ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.lineJoin = 'round'; ctx.stroke();
    ctx.beginPath(); ctx.arc(X(xs.length - 1), Y(xs[xs.length - 1]), 3, 0, 6.2832); ctx.fillStyle = col; ctx.fill();
  };

  window.DeskCharts = { LineChart: LineChart, Candles: Candles, Spark: Spark };
})();
