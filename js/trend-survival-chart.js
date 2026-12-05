/**
 * MITS 360° - MITS Trend & Survival Chart (Native SVG Interactive Module)
 *
 * Strictly EOD-only & Read-Only:
 * - Renders Structure Ribbon (default) or OHLC Candlestick view over 3M (63D), 6M (126D), or 1Y/All (~270D).
 * - Renders synchronized Delivery Volume/Intensity OR Drawdown Survival (Stock vs NIFTY 500) lower strip.
 * - Never draws price/MA continuity across detected corporate-action discontinuities.
 * - Never invents missing bars, delivery %, or early market regime data.
 */
(function (global) {
  'use strict';

  var NS = (global.MITS_MS = global.MITS_MS || {});

  var chartViewState = {
    range: '3M',       // '3M' | '6M' | 'ALL'
    mode: 'ribbon',    // 'ribbon' | 'candles'
    lower: 'volume',   // 'volume' | 'drawdown'
    lastSymbol: '',
    lastProfile: ''
  };

  function getWindowStart(chartData, rangeKey) {
    var n = chartData.dates.length;
    if (rangeKey === '3M') return Math.max(0, n - 63);
    if (rangeKey === '6M') return Math.max(0, n - 126);
    return 0;
  }

  function findSegmentRanges(len, startIdx, discontinuities) {
    var discInWindow = [];
    (discontinuities || []).forEach(function (d) {
      if (d.index > startIdx && d.index < startIdx + len) {
        discInWindow.push(d);
      }
    });
    discInWindow.sort(function (a, b) { return a.index - b.index; });

    var segs = [];
    var curStart = 0;
    discInWindow.forEach(function (d) {
      var rel = d.index - startIdx;
      if (rel > curStart) {
        segs.push([curStart, rel - 1]);
      }
      curStart = rel;
    });
    if (curStart <= len - 1) {
      segs.push([curStart, len - 1]);
    }
    return { segments: segs, discInWindow: discInWindow };
  }

  function formatCompactVol(vol) {
    if (vol === null || vol === undefined || !isFinite(vol)) return 'N/A';
    var n = Number(vol);
    if (n >= 1e7) return (n / 1e7).toFixed(2) + 'Cr';
    if (n >= 1e5) return (n / 1e5).toFixed(2) + 'L';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(Math.round(n));
  }

  function formatPrice(val) {
    if (val === null || val === undefined || !isFinite(val)) return 'N/A';
    return '&#8377;' + Number(val).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function buildSegmentedPath(values, segs, xAt, yAt) {
    var cmds = [];
    segs.forEach(function (seg) {
      var openRun = false;
      for (var i = seg[0]; i <= seg[1]; i++) {
        var v = values[i];
        if (v === null || v === undefined || !isFinite(v)) {
          openRun = false;
          continue;
        }
        cmds.push((openRun ? 'L' : 'M') + xAt(i).toFixed(1) + ' ' + yAt(v).toFixed(1));
        openRun = true;
      }
    });
    return cmds.join(' ');
  }

  function buildBandPolygonPaths(upperArr, lowerArr, segs, xAt, yAt) {
    var paths = [];
    segs.forEach(function (seg) {
      var runIdx = [];
      for (var i = seg[0]; i <= seg[1]; i++) {
        var u = upperArr[i];
        var l = lowerArr[i];
        if (u != null && l != null && isFinite(u) && isFinite(l)) {
          runIdx.push(i);
        } else {
          if (runIdx.length >= 2) paths.push(flushBand(runIdx));
          runIdx = [];
        }
      }
      if (runIdx.length >= 2) paths.push(flushBand(runIdx));
    });
    function flushBand(idxs) {
      var top = idxs.map(function (idx, pos) {
        return (pos === 0 ? 'M' : 'L') + xAt(idx).toFixed(1) + ' ' + yAt(upperArr[idx]).toFixed(1);
      });
      var bot = [];
      for (var j = idxs.length - 1; j >= 0; j--) {
        var idx = idxs[j];
        bot.push('L' + xAt(idx).toFixed(1) + ' ' + yAt(lowerArr[idx]).toFixed(1));
      }
      return top.concat(bot).join(' ') + ' Z';
    }
    return paths;
  }

  function buildRibbonFillPaths(emaArr, dmaArr, segs, xAt, yAt) {
    var areas = [];
    segs.forEach(function (seg) {
      var run = [];
      var curSign = null;
      for (var i = seg[0]; i <= seg[1]; i++) {
        var e = emaArr[i];
        var d = dmaArr[i];
        if (e != null && d != null && isFinite(e) && isFinite(d)) {
          var s = e >= d ? 'bull' : 'bear';
          if (curSign && curSign !== s && run.length >= 1) {
            run.push(i);
            areas.push({ sign: curSign, path: toPoly(run) });
            run = [i];
          } else {
            run.push(i);
          }
          curSign = s;
        } else {
          if (run.length >= 2 && curSign) areas.push({ sign: curSign, path: toPoly(run) });
          run = [];
          curSign = null;
        }
      }
      if (run.length >= 2 && curSign) areas.push({ sign: curSign, path: toPoly(run) });
    });
    function toPoly(idxs) {
      var fwd = idxs.map(function (idx, p) {
        return (p === 0 ? 'M' : 'L') + xAt(idx).toFixed(1) + ' ' + yAt(emaArr[idx]).toFixed(1);
      });
      var rev = [];
      for (var k = idxs.length - 1; k >= 0; k--) {
        var idx = idxs[k];
        rev.push('L' + xAt(idx).toFixed(1) + ' ' + yAt(dmaArr[idx]).toFixed(1));
      }
      return fwd.concat(rev).join(' ') + ' Z';
    }
    return areas;
  }

  function computeWindowDrawdowns(cSlice, bcSlice) {
    var ddS = [];
    var ddB = [];
    var maxS = -Infinity;
    var maxB = -Infinity;
    for (var i = 0; i < cSlice.length; i++) {
      var sv = cSlice[i];
      if (sv != null && isFinite(sv) && sv > 0) {
        if (sv > maxS) maxS = sv;
        ddS.push(((sv / maxS) - 1.0) * 100.0);
      } else {
        ddS.push(null);
      }
      var bv = bcSlice[i];
      if (bv != null && isFinite(bv) && bv > 0) {
        if (bv > maxB) maxB = bv;
        ddB.push(((bv / maxB) - 1.0) * 100.0);
      } else {
        ddB.push(null);
      }
    }
    return { stockDd: ddS, benchDd: ddB };
  }

  function renderCard(mountEl, stockDetail, opts) {
    if (!mountEl) return;
    var UI = NS.UI;
    if (!stockDetail) {
      mountEl.innerHTML = '';
      return;
    }

    var cd = stockDetail.trendSurvivalChart;
    if (!cd || !Array.isArray(cd.dates) || cd.dates.length < 2) {
      mountEl.innerHTML =
        '<section class="mits-ms-tsc-card" aria-label="MITS Trend and Survival Chart">' +
          '<div class="mits-ms-tsc-header">' +
            '<div class="mits-ms-card-title-group">' +
              '<div class="mits-ms-card-title">MITS TREND &amp; SURVIVAL CHART</div>' +
              '<div class="mits-ms-card-subtitle">Historical EOD price structure, delivery intensity &amp; benchmark survival</div>' +
            '</div>' +
            '<span class="mits-ms-badge mits-ms-badge-watch">Chart Unavailable</span>' +
          '</div>' +
          '<div class="mits-ms-tsc-body">' +
            '<div class="mits-ms-tsc-warn is-info">Insufficient valid historical EOD sessions are available to render the interactive Trend &amp; Survival Chart for this stock.</div>' +
          '</div>' +
        '</section>';
      return;
    }

    opts = opts || {};
    var sym = String(stockDetail.symbol || '').toUpperCase();
    var activeProfile = String(opts.activeProfile || 'swing').toLowerCase();
    if (chartViewState.lastSymbol !== sym) {
      chartViewState.lastSymbol = sym;
      chartViewState.lastProfile = activeProfile;
      chartViewState.range = activeProfile === 'positional' ? '6M' : '3M';
      if (cd.dates.length <= 63) chartViewState.range = 'ALL';
    } else if (chartViewState.lastProfile !== activeProfile) {
      chartViewState.lastProfile = activeProfile;
      chartViewState.range = activeProfile === 'positional' ? '6M' : '3M';
      if (cd.dates.length <= 63) chartViewState.range = 'ALL';
    }

    var startIdx = getWindowStart(cd, chartViewState.range);
    var endIdx = cd.dates.length;
    var len = endIdx - startIdx;
    var dates = cd.dates.slice(startIdx, endIdx);
    var o = cd.o.slice(startIdx, endIdx);
    var h = cd.h.slice(startIdx, endIdx);
    var l = cd.l.slice(startIdx, endIdx);
    var c = cd.c.slice(startIdx, endIdx);
    var v = (cd.v || []).slice(startIdx, endIdx);
    var dp = (cd.dp || []).slice(startIdx, endIdx);
    var ema20 = (cd.ema20 || []).slice(startIdx, endIdx);
    var dma50 = (cd.dma50 || []).slice(startIdx, endIdx);
    var atrUp = (cd.atrUpper || []).slice(startIdx, endIdx);
    var atrLo = (cd.atrLower || []).slice(startIdx, endIdx);
    var bc = (cd.bc || []).slice(startIdx, endIdx);
    var reg = (cd.regime || []).slice(startIdx, endIdx);

    var segInfo = findSegmentRanges(len, startIdx, cd.discontinuities);
    var segs = segInfo.segments;
    var discInWindow = segInfo.discInWindow;
    var hasWindowDisc = discInWindow.length > 0;

    var psc = stockDetail.priceStructureContext || {};
    var dq = psc.dataQuality || {};
    var validPsc = dq.status === 'VALID';
    var res20 = validPsc ? psc.resistance20D : null;
    var swingLow = validPsc ? psc.swingLowReference : null;

    // Upper SVG dimensions
    var W = 820;
    var HU = 278;
    var HL = 108;
    var padL = 14;
    var padR = 68;
    var padTU = 16;
    var padBU = 24;
    var plotW = W - padL - padR;
    var stepX = len > 1 ? plotW / (len - 1) : plotW;

    function xAt(i) {
      if (len <= 1) return padL + plotW / 2;
      return padL + (i / (len - 1)) * plotW;
    }

    // Y domain based strictly on visible price, MA, and optional ATR envelope
    var minY = Infinity;
    var maxY = -Infinity;
    for (var idx = 0; idx < len; idx++) {
      var lowPt = chartViewState.mode === 'candles' ? l[idx] : c[idx];
      var highPt = chartViewState.mode === 'candles' ? h[idx] : c[idx];
      if (lowPt != null && lowPt < minY) minY = lowPt;
      if (highPt != null && highPt > maxY) maxY = highPt;
      if (ema20[idx] != null) {
        if (ema20[idx] < minY) minY = ema20[idx];
        if (ema20[idx] > maxY) maxY = ema20[idx];
      }
      if (dma50[idx] != null) {
        if (dma50[idx] < minY) minY = dma50[idx];
        if (dma50[idx] > maxY) maxY = dma50[idx];
      }
      if (chartViewState.mode === 'ribbon') {
        if (atrLo[idx] != null && atrLo[idx] < minY) minY = atrLo[idx];
        if (atrUp[idx] != null && atrUp[idx] > maxY) maxY = atrUp[idx];
      }
    }
    if (!isFinite(minY) || !isFinite(maxY) || maxY <= minY) {
      minY = (c[len - 1] || 100) * 0.95;
      maxY = (c[len - 1] || 100) * 1.05;
    }
    var yPad = (maxY - minY) * 0.08;
    minY = Math.max(0, minY - yPad);
    maxY = maxY + yPad;

    function yAtU(val) {
      return padTU + (1.0 - (val - minY) / Math.max(1e-6, maxY - minY)) * (HU - padTU - padBU);
    }

    // Market regime shading blocks
    var regimeRects = [];
    var curReg = reg[0];
    var runStart = 0;
    for (var rIdx = 1; rIdx <= len; rIdx++) {
      var nextReg = rIdx < len ? reg[rIdx] : '__END__';
      if (nextReg !== curReg) {
        if (curReg === 1 || curReg === 0) {
          var rx1 = Math.max(padL, xAt(runStart) - stepX * 0.5);
          var rx2 = Math.min(W - padR, xAt(rIdx - 1) + stepX * 0.5);
          var fillCol = curReg === 1 ? 'rgba(16, 185, 129, 0.055)' : 'rgba(245, 158, 11, 0.085)';
          regimeRects.push(
            '<rect x="' + rx1.toFixed(1) + '" y="' + padTU + '" width="' + Math.max(1, rx2 - rx1).toFixed(1) + '" height="' + (HU - padTU - padBU) + '" fill="' + fillCol + '"/>'
          );
        }
        curReg = nextReg;
        runStart = rIdx;
      }
    }

    // Y gridlines (4 ticks)
    var gridHtml = '';
    for (var g = 0; g <= 3; g++) {
      var gv = minY + (g / 3) * (maxY - minY);
      var gy = yAtU(gv);
      gridHtml +=
        '<line x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + gy.toFixed(1) + '" stroke="rgba(148,163,184,0.11)" stroke-dasharray="3 3"/>' +
        '<text x="' + (W - padR + 6) + '" y="' + (gy + 3.5).toFixed(1) + '" fill="#6e809b" font-size="10" font-family="JetBrains Mono, monospace">' + gv.toFixed(gv >= 1000 ? 0 : 1) + '</text>';
    }

    // Reference lines (20D Resistance & Swing Low k=3 when valid & in visible domain)
    var refHtml = '';
    if (res20 && res20.price >= minY && res20.price <= maxY) {
      var ry = yAtU(res20.price);
      var rStart = xAt(Math.max(0, len - 22));
      refHtml +=
        '<line x1="' + rStart.toFixed(1) + '" y1="' + ry.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + ry.toFixed(1) + '" stroke="#f59e0b" stroke-width="1.2" stroke-dasharray="4 3" stroke-opacity="0.8"/>' +
        '<text x="' + (W - padR - 4) + '" y="' + Math.max(padTU + 10, ry - 4).toFixed(1) + '" text-anchor="end" fill="#fbbf24" font-size="9.5" font-weight="600">20D Res ' + res20.price.toFixed(1) + '</text>';
    }
    if (swingLow && swingLow.price >= minY && swingLow.price <= maxY) {
      var sy = yAtU(swingLow.price);
      var sStart = xAt(Math.max(0, len - (swingLow.sessionsAgo + 6)));
      refHtml +=
        '<line x1="' + sStart.toFixed(1) + '" y1="' + sy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + sy.toFixed(1) + '" stroke="#38bdf8" stroke-width="1.2" stroke-dasharray="4 3" stroke-opacity="0.8"/>' +
        '<text x="' + (W - padR - 4) + '" y="' + Math.min(HU - padBU - 4, sy + 11).toFixed(1) + '" text-anchor="end" fill="#38bdf8" font-size="9.5" font-weight="600">Swing Low ' + swingLow.price.toFixed(1) + '</text>';
    }

    // Discontinuity markers
    var lastCaX = [-999, -999, -999];
    var discMarkersHtml = discInWindow.map(function (d) {
      var dx = xAt(d.index - startIdx);
      var bx = Math.max(padL, Math.min(W - padR - 86, dx - 43));
      var lane = 2;
      for (var lIdx = 0; lIdx < lastCaX.length; lIdx++) {
        if (bx - lastCaX[lIdx] >= 90) {
          lane = lIdx;
          break;
        }
      }
      lastCaX[lane] = bx;
      var by = padTU + 2 + lane * 17;
      return (
        '<line x1="' + dx.toFixed(1) + '" y1="' + padTU + '" x2="' + dx.toFixed(1) + '" y2="' + (HU - padBU) + '" stroke="#f59e0b" stroke-width="1.4" stroke-dasharray="3 3"/>' +
        '<rect x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="86" height="15" rx="3" fill="rgba(245,158,11,0.28)" stroke="rgba(245,158,11,0.65)" stroke-width="0.8"/>' +
        '<text x="' + (bx + 43).toFixed(1) + '" y="' + (by + 10.5).toFixed(1) + '" text-anchor="middle" fill="#fde68a" font-size="9" font-weight="700">CA ' + UI.escapeHtml(d.date.slice(5)) + ' (' + d.overnightRatio.toFixed(2) + 'x)</text>'
      );
    }).join('');

    // Main Series SVG (Ribbon or Candles)
    var atrBandHtml = '';
    var maHtml = '';
    var priceHtml = '';
    var dmaPath = buildSegmentedPath(dma50, segs, xAt, yAtU);
    var emaPath = buildSegmentedPath(ema20, segs, xAt, yAtU);
    if (dmaPath) maHtml += '<path d="' + dmaPath + '" fill="none" stroke="#f59e0b" stroke-width="1.4" stroke-opacity="0.9"/>';
    if (emaPath) maHtml += '<path d="' + emaPath + '" fill="none" stroke="#14b8a6" stroke-width="1.6"/>';

    if (chartViewState.mode === 'ribbon') {
      var atrPolys = buildBandPolygonPaths(atrUp, atrLo, segs, xAt, yAtU);
      atrPolys.forEach(function (dStr) {
        atrBandHtml += '<path d="' + dStr + '" fill="rgba(148, 163, 184, 0.09)" stroke="rgba(148, 163, 184, 0.22)" stroke-width="0.8" stroke-dasharray="2 3"/>';
      });
      var ribFills = buildRibbonFillPaths(ema20, dma50, segs, xAt, yAtU);
      ribFills.forEach(function (rb) {
        var rCol = rb.sign === 'bull' ? 'rgba(20, 184, 166, 0.17)' : 'rgba(245, 158, 11, 0.15)';
        maHtml = '<path d="' + rb.path + '" fill="' + rCol + '"/>' + maHtml;
      });
      var closePath = buildSegmentedPath(c, segs, xAt, yAtU);
      if (closePath) {
        priceHtml = '<path d="' + closePath + '" fill="none" stroke="#f8fafc" stroke-width="2.1" stroke-linejoin="round"/>';
      }
    } else {
      var bodyW = Math.max(1.8, Math.min(8.5, stepX * 0.62));
      var candleNodes = [];
      for (var ci = 0; ci < len; ci++) {
        var co = o[ci], ch = h[ci], cl = l[ci], cc = c[ci];
        if (co == null || ch == null || cl == null || cc == null) continue;
        var cx = xAt(ci);
        var bull = cc >= co;
        var col = bull ? '#10b981' : '#ef4444';
        var yH = yAtU(ch), yL = yAtU(cl), yO = yAtU(co), yC = yAtU(cc);
        var topB = Math.min(yO, yC);
        var botB = Math.max(yO, yC);
        var bh = Math.max(1.4, botB - topB);
        candleNodes.push(
          '<line x1="' + cx.toFixed(1) + '" y1="' + yH.toFixed(1) + '" x2="' + cx.toFixed(1) + '" y2="' + yL.toFixed(1) + '" stroke="' + col + '" stroke-width="1.1"/>' +
          '<rect x="' + (cx - bodyW / 2).toFixed(1) + '" y="' + topB.toFixed(1) + '" width="' + bodyW.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="0.6" fill="' + col + '"/>'
        );
      }
      priceHtml = candleNodes.join('');
    }

    // X-axis date ticks (Start, Mid, End)
    var midIdx = Math.floor((len - 1) / 2);
    var xTicksHtml =
      '<text x="' + padL + '" y="' + (HU - 6) + '" fill="#6e809b" font-size="10" font-family="JetBrains Mono, monospace">' + UI.escapeHtml(dates[0]) + '</text>' +
      (len > 10 ? '<text x="' + xAt(midIdx).toFixed(1) + '" y="' + (HU - 6) + '" text-anchor="middle" fill="#6e809b" font-size="10" font-family="JetBrains Mono, monospace">' + UI.escapeHtml(dates[midIdx]) + '</text>' : '') +
      '<text x="' + (W - padR) + '" y="' + (HU - 6) + '" text-anchor="end" fill="#6e809b" font-size="10" font-family="JetBrains Mono, monospace">' + UI.escapeHtml(dates[len - 1]) + '</text>';

    // Lower Synchronized Panel (Delivery Volume OR Drawdown Survival)
    var padTL = 10, padBL = 18;
    var lowerContentHtml = '';
    var lowerNoticeHtml = '';
    var ddData = computeWindowDrawdowns(c, bc);

    if (chartViewState.lower === 'volume') {
      var validVols = v.filter(function (x) { return x != null && isFinite(x) && x > 0; });
      var maxVol = validVols.length ? Math.max.apply(null, validVols) : 1;
      var validDps = dp.filter(function (x) { return x != null && isFinite(x); });
      var avgDp = validDps.length ? validDps.reduce(function (a, b) { return a + b; }, 0) / validDps.length : null;
      var avgVol20 = validVols.length ? validVols.slice(-Math.min(20, validVols.length)).reduce(function (a, b) { return a + b; }, 0) / Math.min(20, validVols.length) : null;

      var barW = Math.max(1.6, Math.min(7.5, stepX * 0.62));
      function yAtV(val) {
        return padTL + (1.0 - Math.min(1, Math.max(0, val / maxVol))) * (HL - padTL - padBL);
      }

      if (avgVol20 !== null) {
        var ay = yAtV(avgVol20);
        lowerContentHtml +=
          '<line x1="' + padL + '" y1="' + ay.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + ay.toFixed(1) + '" stroke="rgba(148,163,184,0.35)" stroke-dasharray="3 3"/>' +
          '<text x="' + (W - padR + 6) + '" y="' + (ay + 3.5).toFixed(1) + '" fill="#6e809b" font-size="9.5" font-family="JetBrains Mono, monospace">20D ' + formatCompactVol(avgVol20) + '</text>';
      }

      for (var vi = 0; vi < len; vi++) {
        var vv = v[vi];
        if (vv == null || vv <= 0) continue;
        var vx = xAt(vi);
        var vy = yAtV(vv);
        var vh = Math.max(1, (HL - padBL) - vy);
        var prevCl = vi > 0 && c[vi - 1] != null ? c[vi - 1] : o[vi];
        var isUp = c[vi] != null && prevCl != null ? c[vi] >= prevCl : true;
        var baseCol = isUp ? '#10b981' : '#ef4444';
        var dVal = dp[vi];
        var highConv = dVal != null && (dVal >= 50 || (avgDp !== null && dVal >= avgDp));
        lowerContentHtml +=
          '<rect x="' + (vx - barW / 2).toFixed(1) + '" y="' + vy.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + vh.toFixed(1) + '" fill="' + baseCol + '" fill-opacity="' + (highConv ? '0.85' : '0.22') + '" stroke="' + baseCol + '" stroke-opacity="' + (highConv ? '0.95' : '0.68') + '" stroke-width="0.9"/>';
      }
      lowerContentHtml +=
        '<text x="' + (W - padR + 6) + '" y="' + (padTL + 9) + '" fill="#6e809b" font-size="9.5" font-family="JetBrains Mono, monospace">' + formatCompactVol(maxVol) + '</text>' +
        '<text x="' + padL + '" y="' + (HL - 4) + '" fill="#9fb0c8" font-size="10">Delivery-Weighted Volume (Solid fill = High Delivery %' + (avgDp !== null ? ' &ge; ' + avgDp.toFixed(1) + '% avg' : '') + '; Hollow = Lower Delivery)</text>';
    } else {
      if (hasWindowDisc) {
        lowerNoticeHtml =
          '<div class="mits-ms-tsc-warn">Continuous Drawdown Survival comparison is paused for this range because an unadjusted corporate-action price step occurred on <strong>' +
          UI.escapeHtml(discInWindow[discInWindow.length - 1].date) +
          '</strong>. Select <strong>3M</strong> or <strong>Delivery Volume</strong> for unaffected post-step inspection.</div>';
        lowerContentHtml =
          '<text x="' + (W / 2) + '" y="' + (HL / 2) + '" text-anchor="middle" fill="#fbbf24" font-size="11.5">Window Drawdown Comparison suppressed across unadjusted corporate-action discontinuity</text>';
      } else {
        var allDd = ddData.stockDd.concat(ddData.benchDd).filter(function (x) { return x != null && isFinite(x); });
        var minDd = allDd.length ? Math.min(-2, Math.floor(Math.min.apply(null, allDd) * 1.15)) : -15;
        function yAtD(val) {
          return padTL + ((0 - val) / Math.max(1e-6, 0 - minDd)) * (HL - padTL - padBL);
        }
        var dTicks = [0, Math.round(minDd / 2), minDd];
        dTicks.forEach(function (dv) {
          var dy = yAtD(dv);
          lowerContentHtml +=
            '<line x1="' + padL + '" y1="' + dy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + dy.toFixed(1) + '" stroke="rgba(148,163,184,0.13)" stroke-dasharray="3 3"/>' +
            '<text x="' + (W - padR + 6) + '" y="' + (dy + 3.5).toFixed(1) + '" fill="#6e809b" font-size="9.5" font-family="JetBrains Mono, monospace">' + dv + '%</text>';
        });
        var benchPath = buildSegmentedPath(ddData.benchDd, [[0, len - 1]], xAt, yAtD);
        var stockPath = buildSegmentedPath(ddData.stockDd, [[0, len - 1]], xAt, yAtD);
        if (benchPath) {
          lowerContentHtml += '<path d="' + benchPath + '" fill="none" stroke="#64748b" stroke-width="1.5" stroke-dasharray="4 3"/>';
        }
        if (stockPath) {
          lowerContentHtml += '<path d="' + stockPath + '" fill="none" stroke="#38bdf8" stroke-width="2"/>';
        }
        lowerContentHtml +=
          '<text x="' + padL + '" y="' + (HL - 4) + '" fill="#9fb0c8" font-size="10">Window Peak-to-Trough Drawdown: <tspan fill="#38bdf8" font-weight="700">' + UI.escapeHtml(sym) + '</tspan> vs <tspan fill="#94a3b8">NIFTY 500 (dashed)</tspan></text>';
      }
    }

    // Assemble warning banner if incomplete history or discontinuities
    var noticesHtml = '';
    if (hasWindowDisc) {
      noticesHtml +=
        '<div class="mits-ms-tsc-warn"><strong>Corporate-Action Discontinuity Guard:</strong> Unadjusted overnight step(s) detected in selected range (' +
        discInWindow.map(function (d) { return UI.escapeHtml(d.date) + ' ' + d.overnightRatio.toFixed(2) + 'x'; }).join(', ') +
        '). Price continuity, EMA20, DMA50, and ATR14 reset strictly across discontinuities.</div>';
    }
    if (cd.sessionsCount < (cd.minFullContextSessions || 126)) {
      noticesHtml +=
        '<div class="mits-ms-tsc-warn is-info"><strong>Limited Historical Depth:</strong> ' +
        cd.sessionsCount + ' valid EOD sessions available (minimum ' + (cd.minFullContextSessions || 126) +
        ' required for full historical context). Showing actual available sessions only.</div>';
    }

    var latestIdx = len - 1;
    function readoutHtml(idxPt) {
      var i = Math.max(0, Math.min(len - 1, idxPt));
      var rgVal = reg[i];
      var rgLabel = rgVal === 1 ? '<span class="mits-ms-pos">BULL_CONSTRUCTIVE</span>' : rgVal === 0 ? '<span style="color:#fbbf24;">CORRECTION_CHOP</span>' : '<span class="mits-ms-muted">N/A</span>';
      var ddS = !hasWindowDisc && ddData.stockDd[i] != null ? ddData.stockDd[i].toFixed(1) + '%' : 'N/A';
      var ddB = !hasWindowDisc && ddData.benchDd[i] != null ? ddData.benchDd[i].toFixed(1) + '%' : 'N/A';
      return (
        '<div class="mits-ms-tsc-readout-group">' +
          '<strong class="mits-ms-num" style="color:var(--mits-text-primary);">' + UI.escapeHtml(dates[i]) + '</strong>' +
          '<span class="mits-ms-num">O ' + formatPrice(o[i]) + '</span>' +
          '<span class="mits-ms-num">H ' + formatPrice(h[i]) + '</span>' +
          '<span class="mits-ms-num">L ' + formatPrice(l[i]) + '</span>' +
          '<span class="mits-ms-num" style="color:#f8fafc;font-weight:700;">C ' + formatPrice(c[i]) + '</span>' +
        '</div>' +
        '<div class="mits-ms-tsc-readout-group">' +
          '<span class="mits-ms-num">EMA20 <strong style="color:#14b8a6;">' + formatPrice(ema20[i]) + '</strong></span>' +
          '<span class="mits-ms-num">DMA50 <strong style="color:#f59e0b;">' + formatPrice(dma50[i]) + '</strong></span>' +
          '<span class="mits-ms-num">Vol <strong>' + formatCompactVol(v[i]) + '</strong> &middot; Del <strong>' + (dp[i] != null ? dp[i].toFixed(1) + '%' : 'N/A') + '</strong></span>' +
          '<span class="mits-ms-num">DD <strong style="color:#38bdf8;">' + ddS + '</strong> vs N500 <strong>' + ddB + '</strong></span>' +
          '<span>Regime: ' + rgLabel + '</span>' +
        '</div>'
      );
    }

    mountEl.innerHTML =
      '<section class="mits-ms-tsc-card" aria-label="MITS Trend and Survival Chart">' +
        '<div class="mits-ms-tsc-header">' +
          '<div class="mits-ms-card-title-group">' +
            '<div class="mits-ms-card-title">MITS TREND &amp; SURVIVAL CHART</div>' +
            '<div class="mits-ms-card-subtitle">' +
              UI.escapeHtml(sym) + ' &middot; NSE EOD (' + len + ' of ' + cd.sessionsCount + ' sessions) &middot; ' +
              (chartViewState.mode === 'ribbon' ? 'Structure Ribbon + &plusmn;2 ATR14 Envelope' : 'OHLC Candlestick') +
              ' &amp; NIFTY 500 Regime Shading' +
            '</div>' +
          '</div>' +
          '<div class="mits-ms-tsc-controls">' +
            '<div class="mits-ms-tsc-seg" role="group" aria-label="Chart Timeframe">' +
              '<button type="button" class="mits-ms-tsc-btn' + (chartViewState.range === '3M' ? ' is-active' : '') + '" data-tsc-range="3M">3M (63D)</button>' +
              '<button type="button" class="mits-ms-tsc-btn' + (chartViewState.range === '6M' ? ' is-active' : '') + '" data-tsc-range="6M">6M (126D)</button>' +
              '<button type="button" class="mits-ms-tsc-btn' + (chartViewState.range === 'ALL' ? ' is-active' : '') + '" data-tsc-range="ALL">1Y / All (' + cd.sessionsCount + 'D)</button>' +
            '</div>' +
            '<div class="mits-ms-tsc-seg" role="group" aria-label="Chart View Mode">' +
              '<button type="button" class="mits-ms-tsc-btn' + (chartViewState.mode === 'ribbon' ? ' is-active' : '') + '" data-tsc-mode="ribbon">Structure Ribbon</button>' +
              '<button type="button" class="mits-ms-tsc-btn' + (chartViewState.mode === 'candles' ? ' is-active' : '') + '" data-tsc-mode="candles">OHLC Candles</button>' +
            '</div>' +
            '<div class="mits-ms-tsc-seg" role="group" aria-label="Lower Strip Mode">' +
              '<button type="button" class="mits-ms-tsc-btn' + (chartViewState.lower === 'volume' ? ' is-active' : '') + '" data-tsc-lower="volume">Delivery Volume</button>' +
              '<button type="button" class="mits-ms-tsc-btn' + (chartViewState.lower === 'drawdown' ? ' is-active' : '') + '" data-tsc-lower="drawdown">Drawdown Survival</button>' +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="mits-ms-tsc-body">' +
          noticesHtml +
          lowerNoticeHtml +
          '<div id="mits-ms-tsc-readout" class="mits-ms-tsc-readout">' + readoutHtml(latestIdx) + '</div>' +
          '<div class="mits-ms-tsc-canvas-wrap" id="mits-ms-tsc-canvas-wrap">' +
            '<svg class="mits-ms-tsc-svg" id="mits-ms-tsc-upper-svg" viewBox="0 0 ' + W + ' ' + HU + '" role="img" aria-label="MITS EOD Price and Trend Ribbon Chart">' +
              regimeRects.join('') +
              gridHtml +
              atrBandHtml +
              maHtml +
              refHtml +
              priceHtml +
              discMarkersHtml +
              xTicksHtml +
              '<line id="mits-ms-tsc-xhair-u" x1="-10" y1="' + padTU + '" x2="-10" y2="' + (HU - padBU) + '" stroke="rgba(226,232,240,0.45)" stroke-width="1" stroke-dasharray="3 3" style="display:none;"/>' +
              '<rect id="mits-ms-tsc-hit-u" x="' + padL + '" y="' + padTU + '" width="' + plotW + '" height="' + (HU - padTU - padBU) + '" fill="transparent" style="cursor:crosshair;"/>' +
            '</svg>' +
            '<svg class="mits-ms-tsc-svg" id="mits-ms-tsc-lower-svg" viewBox="0 0 ' + W + ' ' + HL + '" role="img" aria-label="MITS Delivery Volume or Drawdown Survival Chart">' +
              lowerContentHtml +
              '<line id="mits-ms-tsc-xhair-l" x1="-10" y1="' + padTL + '" x2="-10" y2="' + (HL - padBL) + '" stroke="rgba(226,232,240,0.45)" stroke-width="1" stroke-dasharray="3 3" style="display:none;"/>' +
              '<rect id="mits-ms-tsc-hit-l" x="' + padL + '" y="' + padTL + '" width="' + plotW + '" height="' + (HL - padTL - padBL) + '" fill="transparent" style="cursor:crosshair;"/>' +
            '</svg>' +
            '<div class="mits-ms-tsc-subbar">' +
              '<div class="mits-ms-tsc-legend">' +
                (chartViewState.mode === 'ribbon'
                  ? '<span class="mits-ms-tsc-leg-item"><span class="mits-ms-tsc-swatch" style="background:#f8fafc;"></span>EOD Close</span>'
                  : '<span class="mits-ms-tsc-leg-item"><span class="mits-ms-tsc-swatch" style="background:#10b981;"></span>OHLC Candles</span>') +
                '<span class="mits-ms-tsc-leg-item"><span class="mits-ms-tsc-swatch" style="background:#14b8a6;"></span>20 EMA</span>' +
                '<span class="mits-ms-tsc-leg-item"><span class="mits-ms-tsc-swatch" style="background:#f59e0b;"></span>50 DMA</span>' +
                (chartViewState.mode === 'ribbon'
                  ? '<span class="mits-ms-tsc-leg-item"><span class="mits-ms-tsc-swatch" style="background:rgba(148,163,184,0.45);"></span>&plusmn;2 ATR14 Envelope</span>'
                  : '') +
                '<span class="mits-ms-tsc-leg-item"><span class="mits-ms-tsc-swatch" style="background:rgba(16,185,129,0.38);height:7px;"></span>Bull Regime</span>' +
                '<span class="mits-ms-tsc-leg-item"><span class="mits-ms-tsc-swatch" style="background:rgba(245,158,11,0.42);height:7px;"></span>Chop / Caution</span>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div class="mits-ms-tsc-footnote">' +
            '<span>NSE EOD Historical Data Only &middot; Educational structure &amp; survival context, not investment advice.</span>' +
            '<span class="mits-ms-num">Hover or drag across bars to inspect EOD metrics</span>' +
          '</div>' +
        '</div>' +
      '</section>';

    mountEl.querySelectorAll('[data-tsc-range]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        chartViewState.range = btn.getAttribute('data-tsc-range');
        renderCard(mountEl, stockDetail, opts);
      });
    });
    mountEl.querySelectorAll('[data-tsc-mode]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        chartViewState.mode = btn.getAttribute('data-tsc-mode');
        renderCard(mountEl, stockDetail, opts);
      });
    });
    mountEl.querySelectorAll('[data-tsc-lower]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        chartViewState.lower = btn.getAttribute('data-tsc-lower');
        renderCard(mountEl, stockDetail, opts);
      });
    });

    // Synchronized crosshair & live readout on upper & lower SVGs (mouse + touch)
    var readoutEl = mountEl.querySelector('#mits-ms-tsc-readout');
    var xhU = mountEl.querySelector('#mits-ms-tsc-xhair-u');
    var xhL = mountEl.querySelector('#mits-ms-tsc-xhair-l');
    var hitU = mountEl.querySelector('#mits-ms-tsc-hit-u');
    var hitL = mountEl.querySelector('#mits-ms-tsc-hit-l');

    function scrubAtClientX(svgEl, clientX) {
      if (!svgEl || !readoutEl) return;
      var rect = svgEl.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      var svgX = ((clientX - rect.left) / rect.width) * W;
      var clampedX = Math.max(padL, Math.min(W - padR, svgX));
      var idxPt = len <= 1 ? 0 : Math.round(((clampedX - padL) / plotW) * (len - 1));
      idxPt = Math.max(0, Math.min(len - 1, idxPt));
      var snapX = xAt(idxPt).toFixed(1);
      if (xhU) {
        xhU.setAttribute('x1', snapX);
        xhU.setAttribute('x2', snapX);
        xhU.style.display = 'block';
      }
      if (xhL) {
        xhL.setAttribute('x1', snapX);
        xhL.setAttribute('x2', snapX);
        xhL.style.display = 'block';
      }
      readoutEl.innerHTML = readoutHtml(idxPt);
    }

    function clearScrub() {
      if (xhU) xhU.style.display = 'none';
      if (xhL) xhL.style.display = 'none';
      if (readoutEl) readoutEl.innerHTML = readoutHtml(latestIdx);
    }

    var upperSvg = mountEl.querySelector('#mits-ms-tsc-upper-svg');
    var lowerSvg = mountEl.querySelector('#mits-ms-tsc-lower-svg');

    [
      { hit: hitU, svg: upperSvg },
      { hit: hitL, svg: lowerSvg }
    ].forEach(function (pair) {
      if (!pair.hit || !pair.svg) return;
      pair.hit.addEventListener('mousemove', function (e) { scrubAtClientX(pair.svg, e.clientX); });
      pair.hit.addEventListener('mouseleave', clearScrub);
      pair.hit.addEventListener('touchstart', function (e) {
        if (e.touches && e.touches[0]) scrubAtClientX(pair.svg, e.touches[0].clientX);
      }, { passive: true });
      pair.hit.addEventListener('touchmove', function (e) {
        if (e.touches && e.touches[0]) scrubAtClientX(pair.svg, e.touches[0].clientX);
      }, { passive: true });
    });
  }

  var api = {
    renderCard: renderCard,
    _computeWindowDrawdowns: computeWindowDrawdowns,
    _findSegmentRanges: findSegmentRanges,
    _resetViewStateForTest: function () {
      chartViewState.range = '3M';
      chartViewState.mode = 'ribbon';
      chartViewState.lower = 'volume';
      chartViewState.lastSymbol = '';
      chartViewState.lastProfile = '';
    }
  };

  NS.TrendSurvivalChart = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
