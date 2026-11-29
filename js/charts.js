/**
 * MITS 360° - Momentum Survival Engine
 * Native SVG Institutional Chart Engine (Zero External Chart Library Dependencies)
 * Fully compatible with local Antigravity and standalone WordPress Elementor HTML.
 */
(function (global) {
  'use strict';

  var NS = (global.MITS_MS = global.MITS_MS || {});

  function createTooltip(container) {
    var tip = container.querySelector('.mits-ms-tooltip');
    if (!tip) {
      tip = document.createElement('div');
      tip.className = 'mits-ms-tooltip';
      container.appendChild(tip);
    }
    return tip;
  }

  function positionTooltip(container, tip, clientX, clientY) {
    var rect = container.getBoundingClientRect();
    var x = clientX - rect.left + 12;
    var y = clientY - rect.top - 12;
    if (x + 180 > rect.width) x = Math.max(8, x - 190);
    if (y < 6) y = 12;
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  }

  function renderMomentumGauge(container, score, label) {
    if (!container) return;
    var val = Math.max(0, Math.min(100, Number(score || 0)));
    var cx = 150, cy = 132, r = 98;
    function polar(pct) {
      var ang = Math.PI - (pct / 100) * Math.PI;
      return { x: cx + r * Math.cos(ang), y: cy - r * Math.sin(ang) };
    }
    function arcPath(p1, p2) {
      var a = polar(p1), b = polar(p2);
      return 'M ' + a.x.toFixed(2) + ' ' + a.y.toFixed(2) + ' A ' + r + ' ' + r + ' 0 0 1 ' + b.x.toFixed(2) + ' ' + b.y.toFixed(2);
    }
    var needlePt = polar(val);
    var toneColor = NS.UI.scoreColor(val);

    container.innerHTML =
      '<div class="mits-ms-chart-box" style="max-width:320px;margin:0 auto;">' +
        '<svg class="mits-ms-chart-svg" viewBox="0 0 300 170" aria-label="Market Momentum Health Gauge">' +
          '<path d="' + arcPath(0, 49.5) + '" fill="none" stroke="rgba(239,68,68,0.35)" stroke-width="16" stroke-linecap="butt"/>' +
          '<path d="' + arcPath(50.5, 64.5) + '" fill="none" stroke="rgba(245,158,11,0.42)" stroke-width="16" stroke-linecap="butt"/>' +
          '<path d="' + arcPath(65.5, 74.5) + '" fill="none" stroke="rgba(59,130,246,0.45)" stroke-width="16" stroke-linecap="butt"/>' +
          '<path d="' + arcPath(75.5, 84.5) + '" fill="none" stroke="rgba(20,184,166,0.52)" stroke-width="16" stroke-linecap="butt"/>' +
          '<path d="' + arcPath(85.5, 100) + '" fill="none" stroke="rgba(16,185,129,0.65)" stroke-width="16" stroke-linecap="butt"/>' +
          '<path d="' + arcPath(0, val) + '" fill="none" stroke="' + toneColor + '" stroke-width="6" stroke-linecap="round"/>' +
          '<line x1="' + cx + '" y1="' + cy + '" x2="' + needlePt.x.toFixed(1) + '" y2="' + needlePt.y.toFixed(1) + '" stroke="#eef2f8" stroke-width="2.5" stroke-linecap="round"/>' +
          '<circle cx="' + cx + '" cy="' + cy + '" r="6" fill="' + toneColor + '" stroke="#0b111e" stroke-width="2"/>' +
          '<text x="' + cx + '" y="' + (cy - 28) + '" text-anchor="middle" fill="#eef2f8" font-size="28" font-weight="700" font-family="JetBrains Mono, monospace">' + val.toFixed(1) + '</text>' +
          '<text x="' + cx + '" y="' + (cy - 10) + '" text-anchor="middle" fill="#9fb0c8" font-size="11" font-weight="600">' + NS.UI.escapeHtml(label || 'Health Index') + '</text>' +
          '<text x="36" y="152" fill="#6e809b" font-size="10" font-family="JetBrains Mono, monospace">0</text>' +
          '<text x="150" y="22" text-anchor="middle" fill="#6e809b" font-size="10" font-family="JetBrains Mono, monospace">50</text>' +
          '<text x="260" y="152" text-anchor="end" fill="#6e809b" font-size="10" font-family="JetBrains Mono, monospace">100</text>' +
        '</svg>' +
      '</div>';
  }

  function renderDistributionChart(container, bands) {
    if (!container || !bands) return;
    var maxCount = Math.max.apply(null, bands.map(function (b) { return b.count; }).concat([1]));
    var colors = {
      elite: '#10b981',
      strong: '#14b8a6',
      emerging: '#3b82f6',
      watch: '#f59e0b',
      weak: '#ef4444'
    };

    var rows = bands.map(function (b) {
      var w = Math.max(2, (b.count / maxCount) * 100);
      var col = colors[b.tone] || '#64748b';
      return (
        '<div style="display:flex;flex-direction:column;gap:5px;">' +
          '<div style="display:flex;justify-content:space-between;align-items:baseline;font-size:12px;">' +
            '<span><strong style="color:var(--mits-text-primary);">' + NS.UI.escapeHtml(b.label) + '</strong> <span class="mits-ms-muted mits-ms-num">(' + NS.UI.escapeHtml(b.band) + ')</span></span>' +
            '<span class="mits-ms-num" style="color:var(--mits-text-secondary);"><strong>' + b.count + '</strong> stocks &middot; ' + b.pct.toFixed(1) + '%</span>' +
          '</div>' +
          '<div class="mits-ms-bar-track" style="height:9px;">' +
            '<div class="mits-ms-bar-fill" style="width:' + w.toFixed(1) + '%;background:' + col + ';"></div>' +
          '</div>' +
        '</div>'
      );
    }).join('');

    container.innerHTML = '<div style="display:flex;flex-direction:column;gap:12px;">' + rows + '</div>';
  }

  function renderLifecycleChart(container, stages) {
    if (!container || !stages) return;
    var stageColors = {
      EMERGING: '#3b82f6',
      ACCELERATING: '#14b8a6',
      SUSTAINING: '#10b981',
      EXHAUSTION: '#f59e0b',
      BREAKDOWN: '#ef4444'
    };

    var barSegments = stages.map(function (s) {
      var col = stageColors[s.stage] || '#64748b';
      return '<div title="' + NS.UI.escapeHtml(s.stage + ': ' + s.count + ' (' + s.pct + '%)') + '" style="width:' + s.pct + '%;background:' + col + ';height:100%;"></div>';
    }).join('');

    var cards = stages.map(function (s) {
      var col = stageColors[s.stage] || '#64748b';
      return (
        '<div class="mits-ms-lifecycle-node" style="border-top:2px solid ' + col + ';">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">' +
            NS.UI.lifecycleBadge(s.stage) +
            '<span class="mits-ms-num" style="font-size:13px;font-weight:700;">' + s.count + '</span>' +
          '</div>' +
          '<div class="mits-ms-num" style="font-size:11px;color:var(--mits-text-secondary);">' + s.pct.toFixed(1) + '% of Universe</div>' +
          '<div style="font-size:11px;color:var(--mits-text-muted);line-height:1.35;">' + NS.UI.escapeHtml(s.description) + '</div>' +
        '</div>'
      );
    }).join('');

    container.innerHTML =
      '<div style="display:flex;flex-direction:column;gap:14px;">' +
        '<div style="display:flex;height:12px;border-radius:6px;overflow:hidden;border:1px solid var(--mits-border-subtle);">' + barSegments + '</div>' +
        '<div class="mits-ms-lifecycle-strip">' + cards + '</div>' +
      '</div>';
  }

  function renderSectorHeatmap(container, sectors, onSelectSector) {
    if (!container || !sectors) return;
    function tileBg(score) {
      if (score >= 80) return 'rgba(16, 185, 129, 0.16)';
      if (score >= 70) return 'rgba(20, 184, 166, 0.13)';
      if (score >= 60) return 'rgba(59, 130, 246, 0.11)';
      if (score >= 52) return 'rgba(245, 158, 11, 0.12)';
      return 'rgba(239, 68, 68, 0.14)';
    }
    function tileBorder(score) {
      if (score >= 80) return 'rgba(16, 185, 129, 0.38)';
      if (score >= 70) return 'rgba(20, 184, 166, 0.32)';
      if (score >= 60) return 'rgba(59, 130, 246, 0.28)';
      if (score >= 52) return 'rgba(245, 158, 11, 0.30)';
      return 'rgba(239, 68, 68, 0.34)';
    }

    container.innerHTML =
      '<div class="mits-ms-heatmap-grid">' +
      sectors.map(function (sec) {
        return (
          '<div class="mits-ms-heatmap-tile" data-sector="' + NS.UI.escapeHtml(sec.sector) + '" style="background:' + tileBg(sec.sectorMomentumScore) + ';border-color:' + tileBorder(sec.sectorMomentumScore) + ';">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">' +
              '<span class="mits-ms-num" style="font-size:10.5px;color:var(--mits-text-muted);">#' + sec.sectorRank + '</span>' +
              '<span class="mits-ms-num" style="font-size:14px;font-weight:700;color:' + NS.UI.scoreColor(sec.sectorMomentumScore) + ';">' + sec.sectorMomentumScore.toFixed(1) + '</span>' +
            '</div>' +
            '<div style="font-size:12px;font-weight:700;color:var(--mits-text-primary);line-height:1.3;">' + NS.UI.escapeHtml(sec.sector) + '</div>' +
            '<div style="display:flex;justify-content:space-between;font-size:11px;color:var(--mits-text-secondary);">' +
              '<span>RS ' + sec.sectorRelativeStrength.toFixed(1) + '</span>' +
              '<span class="mits-ms-pos">' + sec.strongStocksCount + ' Strong</span>' +
            '</div>' +
          '</div>'
        );
      }).join('') +
      '</div>';

    if (onSelectSector) {
      container.querySelectorAll('.mits-ms-heatmap-tile').forEach(function (tile) {
        tile.addEventListener('click', function () {
          onSelectSector(tile.getAttribute('data-sector'));
        });
      });
    }
  }

  function renderRelativeStrengthChart(container, series) {
    if (!container || !series || !series.dates) return;
    var W = 680, H = 240, padL = 44, padR = 18, padT = 18, padB = 34;
    var allVals = series.stockVsNifty500.concat(series.sectorVsNifty500, series.nifty500Baseline);
    var minV = Math.floor(Math.min.apply(null, allVals) - 3);
    var maxV = Math.ceil(Math.max.apply(null, allVals) + 3);
    if (maxV <= minV) maxV = minV + 10;

    function xAt(i) {
      return padL + (i / Math.max(1, series.dates.length - 1)) * (W - padL - padR);
    }
    function yAt(v) {
      return padT + (1 - (v - minV) / (maxV - minV)) * (H - padT - padB);
    }
    function buildLine(arr) {
      return arr.map(function (v, i) { return (i === 0 ? 'M' : 'L') + xAt(i).toFixed(1) + ' ' + yAt(v).toFixed(1); }).join(' ');
    }

    var yTicks = [minV, Math.round((minV + maxV) / 2), maxV];
    var gridHtml = yTicks.map(function (v) {
      var y = yAt(v).toFixed(1);
      return '<line x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y + '" stroke="rgba(148,163,184,0.12)" stroke-dasharray="3 3"/>' +
             '<text x="' + (padL - 8) + '" y="' + (Number(y) + 3) + '" text-anchor="end" fill="#6e809b" font-size="10" font-family="JetBrains Mono, monospace">' + v + '</text>';
    }).join('');

    var hoverCols = series.dates.map(function (dt, i) {
      var x = xAt(i);
      return '<g class="mits-ms-rs-pt" data-idx="' + i + '">' +
        '<rect x="' + (x - 24).toFixed(1) + '" y="' + padT + '" width="48" height="' + (H - padT - padB) + '" fill="transparent" style="cursor:crosshair;"/>' +
        '<circle cx="' + x.toFixed(1) + '" cy="' + yAt(series.stockVsNifty500[i]).toFixed(1) + '" r="3.5" fill="#10b981"/>' +
      '</g>';
    }).join('');

    container.innerHTML =
      '<div class="mits-ms-chart-box">' +
        '<div style="display:flex;gap:14px;flex-wrap:wrap;font-size:11.5px;margin-bottom:8px;">' +
          '<span><span style="display:inline-block;width:10px;height:3px;background:#10b981;vertical-align:middle;margin-right:5px;"></span>Stock vs NIFTY 500</span>' +
          '<span><span style="display:inline-block;width:10px;height:3px;background:#3b82f6;vertical-align:middle;margin-right:5px;"></span>Sector vs NIFTY 500</span>' +
          '<span class="mits-ms-muted"><span style="display:inline-block;width:10px;height:2px;background:#6e809b;vertical-align:middle;margin-right:5px;"></span>Benchmark (100)</span>' +
        '</div>' +
        '<svg class="mits-ms-chart-svg" viewBox="0 0 ' + W + ' ' + H + '">' +
          gridHtml +
          '<path d="' + buildLine(series.nifty500Baseline) + '" fill="none" stroke="#64748b" stroke-width="1.4" stroke-dasharray="4 4"/>' +
          '<path d="' + buildLine(series.sectorVsNifty500) + '" fill="none" stroke="#3b82f6" stroke-width="2"/>' +
          '<path d="' + buildLine(series.stockVsNifty500) + '" fill="none" stroke="#10b981" stroke-width="2.5"/>' +
          '<text x="' + padL + '" y="' + (H - 10) + '" fill="#6e809b" font-size="10" font-family="JetBrains Mono, monospace">' + series.dates[0] + '</text>' +
          '<text x="' + (W - padR) + '" y="' + (H - 10) + '" text-anchor="end" fill="#6e809b" font-size="10" font-family="JetBrains Mono, monospace">' + series.dates[series.dates.length - 1] + '</text>' +
          hoverCols +
        '</svg>' +
      '</div>';

    var box = container.querySelector('.mits-ms-chart-box');
    var tip = createTooltip(box);
    box.querySelectorAll('.mits-ms-rs-pt').forEach(function (g) {
      g.addEventListener('mouseenter', function (e) {
        var idx = Number(g.getAttribute('data-idx'));
        tip.innerHTML =
          '<div style="font-weight:700;margin-bottom:3px;">EOD ' + NS.UI.escapeHtml(series.dates[idx]) + '</div>' +
          '<div>Stock RS: <strong class="mits-ms-pos mits-ms-num">' + series.stockVsNifty500[idx].toFixed(1) + '</strong></div>' +
          '<div>Sector RS: <strong style="color:#60a5fa;" class="mits-ms-num">' + series.sectorVsNifty500[idx].toFixed(1) + '</strong></div>';
        tip.classList.add('is-visible');
        positionTooltip(box, tip, e.clientX, e.clientY);
      });
      g.addEventListener('mousemove', function (e) { positionTooltip(box, tip, e.clientX, e.clientY); });
      g.addEventListener('mouseleave', function () { tip.classList.remove('is-visible'); });
    });
  }

  function renderRankHistoryChart(container, rankHistory) {
    if (!container || !rankHistory || !rankHistory.length) return;
    var W = 680, H = 220, padL = 48, padR = 20, padT = 20, padB = 34;
    var ranks = rankHistory.map(function (r) { return r.rank; });
    var maxR = Math.max(50, Math.ceil(Math.max.apply(null, ranks) / 10) * 10);
    var minR = 1;

    function xAt(i) {
      return padL + (i / Math.max(1, rankHistory.length - 1)) * (W - padL - padR);
    }
    function yAt(rk) {
      return padT + ((rk - minR) / Math.max(1, maxR - minR)) * (H - padT - padB);
    }

    var pathD = rankHistory.map(function (pt, i) {
      return (i === 0 ? 'M' : 'L') + xAt(i).toFixed(1) + ' ' + yAt(pt.rank).toFixed(1);
    }).join(' ');

    var ticks = [1, Math.round(maxR / 2), maxR];
    var grid = ticks.map(function (rk) {
      var y = yAt(rk).toFixed(1);
      return '<line x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y + '" stroke="rgba(148,163,184,0.12)" stroke-dasharray="3 3"/>' +
             '<text x="' + (padL - 8) + '" y="' + (Number(y) + 3) + '" text-anchor="end" fill="#6e809b" font-size="10" font-family="JetBrains Mono, monospace">#' + rk + '</text>';
    }).join('');

    var pts = rankHistory.map(function (pt, i) {
      return '<circle class="mits-ms-rk-pt" data-idx="' + i + '" cx="' + xAt(i).toFixed(1) + '" cy="' + yAt(pt.rank).toFixed(1) + '" r="4.5" fill="#14b8a6" stroke="#0b111e" stroke-width="1.5" style="cursor:pointer;"/>';
    }).join('');

    container.innerHTML =
      '<div class="mits-ms-chart-box">' +
        '<svg class="mits-ms-chart-svg" viewBox="0 0 ' + W + ' ' + H + '">' +
          grid +
          '<path d="' + pathD + '" fill="none" stroke="#14b8a6" stroke-width="2.4"/>' +
          '<text x="' + padL + '" y="' + (H - 10) + '" fill="#6e809b" font-size="10" font-family="JetBrains Mono, monospace">' + rankHistory[0].date + '</text>' +
          '<text x="' + (W - padR) + '" y="' + (H - 10) + '" text-anchor="end" fill="#6e809b" font-size="10" font-family="JetBrains Mono, monospace">' + rankHistory[rankHistory.length - 1].date + '</text>' +
          pts +
        '</svg>' +
      '</div>';

    var box = container.querySelector('.mits-ms-chart-box');
    var tip = createTooltip(box);
    box.querySelectorAll('.mits-ms-rk-pt').forEach(function (c) {
      c.addEventListener('mouseenter', function (e) {
        var idx = Number(c.getAttribute('data-idx'));
        var item = rankHistory[idx];
        tip.innerHTML = '<div>EOD ' + NS.UI.escapeHtml(item.date) + '</div><div>Rank: <strong class="mits-ms-pos mits-ms-num">#' + item.rank + '</strong></div>';
        tip.classList.add('is-visible');
        positionTooltip(box, tip, e.clientX, e.clientY);
      });
      c.addEventListener('mousemove', function (e) { positionTooltip(box, tip, e.clientX, e.clientY); });
      c.addEventListener('mouseleave', function () { tip.classList.remove('is-visible'); });
    });
  }

  function renderResilienceScatter(container, records, benchmark, onSelectStock) {
    if (!container || !records) return;
    var observed = records.filter(function (r) {
      return r.resilienceObservationStatus === 'OBSERVED' && r.downsideCapture !== null && r.resilienceScore !== null;
    });
    var unavailCount = records.length - observed.length;

    var W = 680, H = 260, padL = 50, padR = 24, padT = 20, padB = 38;
    var maxDC = 120;
    function xAt(dc) { return padL + (Math.min(maxDC, Math.max(0, dc)) / maxDC) * (W - padL - padR); }
    function yAt(res) { return padT + (1 - Math.min(100, Math.max(0, res)) / 100) * (H - padT - padB); }

    var bX = xAt(benchmark.downsideCapture).toFixed(1);
    var bY = yAt(benchmark.resilienceScore).toFixed(1);

    var dots = observed.map(function (r, i) {
      var x = xAt(r.downsideCapture).toFixed(1);
      var y = yAt(r.resilienceScore).toFixed(1);
      var col = NS.UI.scoreColor(r.resilienceScore);
      return (
        '<g class="mits-ms-surv-dot" data-idx="' + i + '" style="cursor:pointer;">' +
          '<circle cx="' + x + '" cy="' + y + '" r="6" fill="' + col + '" fill-opacity="0.85" stroke="#0b111e" stroke-width="1.5"/>' +
          '<text x="' + (Number(x) + 8) + '" y="' + (Number(y) + 3) + '" fill="#9fb0c8" font-size="9.5" font-weight="600">' + NS.UI.escapeHtml(r.symbol) + '</text>' +
        '</g>'
      );
    }).join('');

    container.innerHTML =
      '<div class="mits-ms-chart-box">' +
        '<svg class="mits-ms-chart-svg" viewBox="0 0 ' + W + ' ' + H + '">' +
          '<line x1="' + padL + '" y1="' + bY + '" x2="' + (W - padR) + '" y2="' + bY + '" stroke="rgba(245,158,11,0.38)" stroke-dasharray="4 4"/>' +
          '<line x1="' + bX + '" y1="' + padT + '" x2="' + bX + '" y2="' + (H - padB) + '" stroke="rgba(245,158,11,0.38)" stroke-dasharray="4 4"/>' +
          '<circle cx="' + bX + '" cy="' + bY + '" r="6" fill="#f59e0b" stroke="#0b111e" stroke-width="1.5"/>' +
          '<text x="' + (Number(bX) - 8) + '" y="' + (Number(bY) - 10) + '" text-anchor="end" fill="#fbbf24" font-size="10" font-weight="700">NIFTY 500 Benchmark</text>' +
          '<text x="' + (W / 2) + '" y="' + (H - 8) + '" text-anchor="middle" fill="#6e809b" font-size="10.5">Downside Capture Ratio (%) — Lower is Better</text>' +
          '<text x="14" y="' + (H / 2) + '" text-anchor="middle" fill="#6e809b" font-size="10.5" transform="rotate(-90 14 ' + (H / 2) + ')">Resilience Score</text>' +
          dots +
        '</svg>' +
        (unavailCount > 0
          ? '<div class="mits-ms-muted" style="font-size:11.5px;margin-top:6px;">Note: ' + unavailCount + ' record(s) with INSUFFICIENT_HISTORY (null resilience) are excluded from the scatter plot rather than plotted as 0.</div>'
          : '') +
      '</div>';

    var box = container.querySelector('.mits-ms-chart-box');
    var tip = createTooltip(box);
    box.querySelectorAll('.mits-ms-surv-dot').forEach(function (g) {
      var rec = observed[Number(g.getAttribute('data-idx'))];
      g.addEventListener('mouseenter', function (e) {
        tip.innerHTML =
          '<div><strong>' + NS.UI.escapeHtml(rec.symbol) + '</strong> (' + NS.UI.escapeHtml(rec.sector) + ')</div>' +
          '<div>Resilience Score: <strong class="mits-ms-pos mits-ms-num">' + rec.resilienceScore.toFixed(1) + '</strong></div>' +
          '<div>Downside Capture: <span class="mits-ms-num">' + rec.downsideCapture.toFixed(1) + '%</span> &middot; Max DD: <span class="mits-ms-num">' + rec.maxDrawdownPct.toFixed(1) + '%</span></div>';
        tip.classList.add('is-visible');
        positionTooltip(box, tip, e.clientX, e.clientY);
      });
      g.addEventListener('mousemove', function (e) { positionTooltip(box, tip, e.clientX, e.clientY); });
      g.addEventListener('mouseleave', function () { tip.classList.remove('is-visible'); });
      g.addEventListener('click', function () {
        if (onSelectStock) onSelectStock(rec.symbol);
      });
    });
  }

  function renderEquityCurvePlaceholder(container, config) {
    if (!container) return;
    container.innerHTML =
      '<div style="border:1px dashed var(--mits-border-strong);border-radius:var(--mits-radius-md);padding:26px 20px;background:rgba(8,13,23,0.45);text-align:center;">' +
        '<svg viewBox="0 0 640 160" style="width:100%;max-width:640px;height:auto;display:block;margin:0 auto 14px;" aria-label="Equity Curve Structural Placeholder">' +
          '<line x1="32" y1="20" x2="32" y2="135" stroke="rgba(148,163,184,0.22)"/>' +
          '<line x1="32" y1="135" x2="616" y2="135" stroke="rgba(148,163,184,0.22)"/>' +
          '<line x1="32" y1="78" x2="616" y2="78" stroke="rgba(148,163,184,0.1)" stroke-dasharray="4 4"/>' +
          '<line x1="32" y1="42" x2="616" y2="42" stroke="rgba(148,163,184,0.1)" stroke-dasharray="4 4"/>' +
          '<text x="324" y="84" text-anchor="middle" fill="#9fb0c8" font-size="13" font-weight="600">PHASE 1 UI PLACEHOLDER — BACKTEST ENGINE PENDING PHASE 2+</text>' +
          '<text x="324" y="106" text-anchor="middle" fill="#6e809b" font-size="11">No historical simulation or fabricated equity curve is generated in Phase 1.</text>' +
        '</svg>' +
        '<div style="font-size:12px;color:var(--mits-text-secondary);">Configured Frame: <strong>' + NS.UI.escapeHtml(config.profileLabel) + '</strong> &middot; Rebalance: <strong>' + NS.UI.escapeHtml(config.rebalance) + '</strong> &middot; Benchmark: <strong>' + NS.UI.escapeHtml(config.benchmark) + '</strong> &middot; Cost: <span class="mits-ms-num">' + NS.UI.escapeHtml(config.costBps) + ' bps</span></div>' +
      '</div>';
  }

  NS.Charts = {
    renderMomentumGauge: renderMomentumGauge,
    renderDistributionChart: renderDistributionChart,
    renderLifecycleChart: renderLifecycleChart,
    renderSectorHeatmap: renderSectorHeatmap,
    renderRelativeStrengthChart: renderRelativeStrengthChart,
    renderRankHistoryChart: renderRankHistoryChart,
    renderResilienceScatter: renderResilienceScatter,
    renderEquityCurvePlaceholder: renderEquityCurvePlaceholder
  };
})(window);
