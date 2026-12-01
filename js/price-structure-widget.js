/**
 * MITS 360° - Price Structure & Volatility Context UI Widget (Phase 2 Isolated Component)
 *
 * Strictly factual & educational:
 * - Displays actual calculated EOD levels (EMA20, DMA50, Swing Low k=3, 20D Resistance,
 *   ±2.0 ATR14 Volatility Band, NIFTY 500 Market Regime, and Data Quality Safeguards).
 * - Never shows prescriptive BUY/SELL signals, automated stop-losses, or profit targets.
 * - Backward compatible: renders nothing if `stockDetail.priceStructureContext` is absent.
 */
(function (global) {
  'use strict';

  var NS = (global.MITS_MS = global.MITS_MS || {});

  function fmtSignedNum(val, decimals, prefix, suffix) {
    if (val === null || val === undefined || isNaN(Number(val))) {
      return '<span class="mits-ms-muted">Unavailable</span>';
    }
    var n = Number(val);
    var d = decimals === undefined ? 2 : decimals;
    var sign = n > 0 ? '+' : '';
    var p = prefix || '';
    var s = suffix || '';
    return '<span class="mits-ms-num">' + sign + p + n.toFixed(d) + s + '</span>';
  }

  function kvRow(label, valueHtml) {
    return (
      '<div class="mits-ms-psc-row">' +
        '<span class="mits-ms-muted">' + NS.UI.escapeHtml(label) + '</span>' +
        '<span style="text-align:right;">' + valueHtml + '</span>' +
      '</div>'
    );
  }

  function renderPriceLadderSvg(container, psc) {
    if (!container || !psc || !psc.priceLadderLevels || psc.priceLadderLevels.length < 2) {
      return;
    }

    var UI = NS.UI;
    var levels = psc.priceLadderLevels.slice().sort(function (a, b) { return a.price - b.price; });
    var minP = levels[0].price;
    var maxP = levels[levels.length - 1].price;
    var span = Math.max(1e-6, maxP - minP);
    var padPrice = span * 0.08;
    var lo = minP - padPrice;
    var hi = maxP + padPrice;

    var W = 760;
    var H = 178;
    var padL = 44;
    var padR = 44;
    var axisY = 92;

    function xFor(px) {
      return padL + ((px - lo) / (hi - lo)) * (W - padL - padR);
    }

    var roleColors = {
      band: '#64748b',
      reference: '#38bdf8',
      ma: '#14b8a6',
      cmp: '#f8fafc',
      resistance: '#f59e0b'
    };

    // Volatility band shading between ATR_LOWER and ATR_UPPER
    var bandLo = levels.find(function (l) { return l.key === 'ATR_LOWER'; });
    var bandHi = levels.find(function (l) { return l.key === 'ATR_UPPER'; });
    var bandRectHtml = '';
    if (bandLo && bandHi) {
      var bx1 = xFor(bandLo.price);
      var bx2 = xFor(bandHi.price);
      bandRectHtml =
        '<rect x="' + bx1.toFixed(1) + '" y="' + (axisY - 11) + '" width="' + Math.max(2, bx2 - bx1).toFixed(1) + '" height="22" rx="4" fill="rgba(148,163,184,0.13)" stroke="rgba(148,163,184,0.28)" stroke-dasharray="3 3"/>';
    }

    // Overlap-aware label staggering above/below axis
    var topLastX = [-999, -999];
    var botLastX = [-999, -999];
    var markersHtml = levels.map(function (lvl, idx) {
      var x = xFor(lvl.price);
      var col = roleColors[lvl.role] || '#9fb0c8';
      var isCmp = lvl.key === 'CMP';
      var above = idx % 2 === 0;
      var laneIdx = 0;

      if (above) {
        if (x - topLastX[0] < 96) laneIdx = 1;
        topLastX[laneIdx] = x;
      } else {
        if (x - botLastX[0] < 96) laneIdx = 1;
        botLastX[laneIdx] = x;
      }

      var labelY = above ? (laneIdx === 0 ? 46 : 20) : (laneIdx === 0 ? 138 : 164);
      var priceY = above ? (labelY + 13) : (labelY + 13);
      if (!above && laneIdx === 1) {
        labelY = 152;
        priceY = 165;
      }
      var anchor = x < 95 ? 'start' : (x > W - 95 ? 'end' : 'middle');
      var r = isCmp ? 6.5 : 4.5;

      return (
        '<g>' +
          '<line x1="' + x.toFixed(1) + '" y1="' + (above ? priceY + 4 : axisY + 6) + '" x2="' + x.toFixed(1) + '" y2="' + (above ? axisY - 6 : labelY - 10) + '" stroke="' + col + '" stroke-opacity="0.55" stroke-width="1.2"/>' +
          '<circle cx="' + x.toFixed(1) + '" cy="' + axisY + '" r="' + r + '" fill="' + col + '" stroke="#0b111e" stroke-width="' + (isCmp ? '2' : '1.5') + '"/>' +
          '<text x="' + x.toFixed(1) + '" y="' + labelY + '" text-anchor="' + anchor + '" fill="' + (isCmp ? '#ffffff' : '#cbd5e1') + '" font-size="10.5" font-weight="' + (isCmp ? '700' : '600') + '">' + UI.escapeHtml(lvl.label) + '</text>' +
          '<text x="' + x.toFixed(1) + '" y="' + priceY + '" text-anchor="' + anchor + '" fill="' + col + '" font-size="10.5" font-family="JetBrains Mono, monospace" font-weight="700">&#8377;' + lvl.price.toFixed(2) + '</text>' +
        '</g>'
      );
    }).join('');

    container.innerHTML =
      '<div class="mits-ms-psc-ladder-wrap">' +
        '<div class="mits-ms-psc-ladder-head">' +
          '<strong>Calculated Price Structure Reference Ladder (EOD ' + UI.escapeHtml(psc.eodDate) + ')</strong>' +
          '<span class="mits-ms-muted">Actual historical levels only &middot; No target or stop-loss signals</span>' +
        '</div>' +
        '<svg class="mits-ms-chart-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Price Structure Reference Ladder">' +
          bandRectHtml +
          '<line x1="' + padL + '" y1="' + axisY + '" x2="' + (W - padR) + '" y2="' + axisY + '" stroke="rgba(148,163,184,0.35)" stroke-width="2"/>' +
          markersHtml +
        '</svg>' +
        '<div class="mits-ms-psc-legend">' +
          '<span class="mits-ms-psc-legend-item"><span class="mits-ms-psc-dot" style="background:#f8fafc;"></span>Current EOD Close</span>' +
          '<span class="mits-ms-psc-legend-item"><span class="mits-ms-psc-dot" style="background:#14b8a6;"></span>20 EMA / 50 DMA</span>' +
          '<span class="mits-ms-psc-legend-item"><span class="mits-ms-psc-dot" style="background:#38bdf8;"></span>Swing Low (k=3)</span>' +
          '<span class="mits-ms-psc-legend-item"><span class="mits-ms-psc-dot" style="background:#f59e0b;"></span>20D Resistance</span>' +
          '<span class="mits-ms-psc-legend-item"><span class="mits-ms-psc-dot" style="background:#64748b;"></span>&#177;2.0 ATR14 Volatility Band</span>' +
        '</div>' +
      '</div>';
  }

  function renderCard(mountEl, stockDetail) {
    if (!mountEl || !stockDetail || !stockDetail.priceStructureContext) {
      return;
    }

    var UI = NS.UI;
    var psc = stockDetail.priceStructureContext;
    var dq = psc.dataQuality || {};
    var reg = psc.marketRegime || {};
    var ema = psc.ema20Extension;
    var dma50 = psc.dma50Extension;
    var sw = psc.swingLowReference;
    var res20 = psc.resistance20D;
    var band = psc.atr14VolatilityBand;

    var isHealthy = dq.status === 'VALID';
    var dqBadgeClass = isHealthy ? 'mits-ms-psc-badge-neutral' : 'mits-ms-badge-watch';
    var regBadgeClass = reg.status === 'BULL_CONSTRUCTIVE' ? 'mits-ms-badge-strong' : 'mits-ms-badge-watch';

    var warningsHtml = '';
    if (dq.status === 'INSUFFICIENT_HISTORY' || dq.status === 'CORPORATE_ACTION_WARNING' || dq.status === 'UNAVAILABLE') {
      warningsHtml =
        '<div class="mits-ms-psc-alert">' +
          '<strong>' + UI.escapeHtml(dq.label || 'DATA QUALITY SAFEGUARD ACTIVE') + ':</strong> ' +
          UI.escapeHtml((dq.warnings && dq.warnings[0]) || 'Derived levels suppressed for data safety.') +
        '</div>';
    } else if (dq.warnings && dq.warnings.length) {
      warningsHtml =
        '<div class="mits-ms-psc-alert is-info">' +
          UI.escapeHtml(dq.warnings.join(' ')) +
        '</div>';
    }

    // A. EMA20 Extension Panel
    var emaHtml;
    if (ema) {
      var emaBadgeCls = ema.statusLabel === 'EXTENDED – CAUTION' ? 'mits-ms-badge-watch' : 'mits-ms-psc-badge-neutral';
      emaHtml =
        '<div class="mits-ms-psc-panel">' +
          '<div class="mits-ms-psc-panel-head">' +
            '<span class="mits-ms-psc-panel-title">A. EMA20 Price Extension</span>' +
            '<span class="mits-ms-badge ' + emaBadgeCls + '">' + UI.escapeHtml(ema.statusLabel) + '</span>' +
          '</div>' +
          '<div class="mits-ms-psc-rows">' +
            kvRow('EOD Close (CMP)', '<strong class="mits-ms-num">' + UI.fmtCurrency(ema.cmp) + '</strong>') +
            kvRow('20 EMA Value', '<span class="mits-ms-num">' + UI.fmtCurrency(ema.ema20) + '</span>') +
            kvRow('Abs Distance', fmtSignedNum(ema.absDistance, 2, '&#8377;', '')) +
            kvRow('% Distance', UI.fmtSignedPct(ema.pctDistance, 2)) +
            kvRow('ATR Extension', fmtSignedNum(ema.atrExtension, 2, '', ' ATR')) +
            kvRow('Calculation Date', '<span class="mits-ms-num">' + UI.escapeHtml(ema.calculationDate) + '</span>') +
          '</div>' +
          '<div class="mits-ms-psc-note">' + UI.escapeHtml(ema.explanation) + '</div>' +
        '</div>';
    } else {
      emaHtml = unavailablePanel('A. EMA20 Price Extension', dq.label || 'Unavailable');
    }

    // B. DMA50 Extension Panel
    var dma50Html;
    if (dma50) {
      dma50Html =
        '<div class="mits-ms-psc-panel">' +
          '<div class="mits-ms-psc-panel-head">' +
            '<span class="mits-ms-psc-panel-title">B. DMA50 Price Extension</span>' +
            '<span class="mits-ms-badge mits-ms-psc-badge-neutral">' + UI.escapeHtml(dma50.positionLabel) + '</span>' +
          '</div>' +
          '<div class="mits-ms-psc-rows">' +
            kvRow('EOD Close (CMP)', '<strong class="mits-ms-num">' + UI.fmtCurrency(dma50.cmp) + '</strong>') +
            kvRow('50 DMA Value', '<span class="mits-ms-num">' + UI.fmtCurrency(dma50.dma50) + '</span>') +
            kvRow('Abs Distance', fmtSignedNum(dma50.absDistance, 2, '&#8377;', '')) +
            kvRow('% Distance', UI.fmtSignedPct(dma50.pctDistance, 2)) +
            kvRow('ATR Distance', fmtSignedNum(dma50.atrExtension, 2, '', ' ATR')) +
          '</div>' +
          '<div class="mits-ms-psc-note">' + UI.escapeHtml(dma50.explanation) + '</div>' +
        '</div>';
    } else {
      dma50Html = unavailablePanel('B. DMA50 Price Extension', dq.label || 'Unavailable');
    }

    // C. Swing Low Reference (k=3)
    var swHtml;
    if (sw) {
      swHtml =
        '<div class="mits-ms-psc-panel">' +
          '<div class="mits-ms-psc-panel-head">' +
            '<span class="mits-ms-psc-panel-title">C. Swing Low Reference (k=3)</span>' +
            '<span class="mits-ms-badge mits-ms-psc-badge-neutral">Confirmed Pivot</span>' +
          '</div>' +
          '<div class="mits-ms-psc-rows">' +
            kvRow('Swing Low Price', '<strong class="mits-ms-num">' + UI.fmtCurrency(sw.price) + '</strong>') +
            kvRow('Confirmed Date', '<span class="mits-ms-num">' + UI.escapeHtml(sw.date) + '</span>') +
            kvRow('Distance (\u20b9)', fmtSignedNum(sw.distanceFromCmpRs, 2, '&#8377;', '')) +
            kvRow('Distance (%)', UI.fmtSignedPct(sw.distanceFromCmpPct, 2)) +
            kvRow('Sessions Ago', '<span class="mits-ms-num">' + sw.sessionsAgo + '</span>') +
          '</div>' +
          '<div class="mits-ms-psc-note">' + UI.escapeHtml(sw.disclaimer) + '</div>' +
        '</div>';
    } else {
      swHtml = unavailablePanel('C. Swing Low Reference (k=3)', isHealthy ? 'No confirmed k=3 swing low found in window.' : (dq.label || 'Unavailable'));
    }

    // D. 20-Day Resistance Reference
    var resHtml;
    if (res20) {
      resHtml =
        '<div class="mits-ms-psc-panel">' +
          '<div class="mits-ms-psc-panel-head">' +
            '<span class="mits-ms-psc-panel-title">D. 20-Day Resistance Reference</span>' +
            '<span class="mits-ms-badge mits-ms-psc-badge-neutral">' + (res20.isCmpAboveReference ? 'CMP > 20D High' : 'CMP <= 20D High') + '</span>' +
          '</div>' +
          '<div class="mits-ms-psc-rows">' +
            kvRow('20D High Price', '<strong class="mits-ms-num">' + UI.fmtCurrency(res20.price) + '</strong>') +
            kvRow('Reference Date', '<span class="mits-ms-num">' + UI.escapeHtml(res20.date) + '</span>') +
            kvRow('Distance (\u20b9)', fmtSignedNum(res20.distanceFromCmpRs, 2, '&#8377;', '')) +
            kvRow('Distance (%)', UI.fmtSignedPct(res20.distanceFromCmpPct, 2)) +
          '</div>' +
          '<div class="mits-ms-psc-note">' + UI.escapeHtml(res20.methodology) + '</div>' +
        '</div>';
    } else {
      resHtml = unavailablePanel('D. 20-Day Resistance Reference', dq.label || 'Unavailable');
    }

    // E. ATR14 Volatility Risk Band (2.0 x ATR14)
    var bandHtml;
    if (band) {
      bandHtml =
        '<div class="mits-ms-psc-panel">' +
          '<div class="mits-ms-psc-panel-head">' +
            '<span class="mits-ms-psc-panel-title">E. ATR14 Volatility Risk Band</span>' +
            '<span class="mits-ms-badge mits-ms-psc-badge-neutral">2.0 &times; ATR14</span>' +
          '</div>' +
          '<div style="font-size:10.5px;font-weight:700;letter-spacing:0.05em;color:#cbd5e1;background:rgba(148,163,184,0.12);padding:4px 8px;border-radius:4px;">' +
            UI.escapeHtml(band.label) +
          '</div>' +
          '<div class="mits-ms-psc-rows">' +
            kvRow('Current EOD Close', '<strong class="mits-ms-num">' + UI.fmtCurrency(band.cmp) + '</strong>') +
            kvRow('Lower Reference (-2 ATR)', '<span class="mits-ms-num">' + UI.fmtCurrency(band.lowerReference) + '</span>') +
            kvRow('Upper Reference (+2 ATR)', '<span class="mits-ms-num">' + UI.fmtCurrency(band.upperReference) + '</span>') +
            kvRow('ATR14 (\u20b9 / %)', '<span class="mits-ms-num">' + UI.fmtCurrency(band.atr14) + ' (' + band.atrPct.toFixed(2) + '%)</span>') +
          '</div>' +
          '<div class="mits-ms-psc-note">' + UI.escapeHtml(band.explanation) + '</div>' +
        '</div>';
    } else {
      bandHtml = unavailablePanel('E. ATR14 Volatility Risk Band', dq.label || 'Unavailable');
    }

    // F. NIFTY 500 Market Regime & Data Quality Status
    var regHtml =
      '<div class="mits-ms-psc-panel">' +
        '<div class="mits-ms-psc-panel-head">' +
          '<span class="mits-ms-psc-panel-title">F. Market Regime &amp; Data Quality</span>' +
          '<span class="mits-ms-badge ' + regBadgeClass + '">' + UI.escapeHtml(reg.status || 'UNAVAILABLE') + '</span>' +
        '</div>' +
        '<div class="mits-ms-psc-rows">' +
          kvRow('NIFTY 500 EOD', '<span class="mits-ms-num">' + (reg.close != null ? Number(reg.close).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : 'Unavailable') + '</span>') +
          kvRow('NIFTY 500 50 DMA', '<span class="mits-ms-num">' + (reg.dma50 != null ? Number(reg.dma50).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : 'Unavailable') + '</span>') +
          kvRow('Index EOD Date', '<span class="mits-ms-num">' + UI.escapeHtml(reg.eodDate || 'Unavailable') + '</span>') +
          kvRow('Valid EOD Sessions', '<span class="mits-ms-num">' + (dq.sessionsAvailable != null ? dq.sessionsAvailable : '0') + ' / ' + (dq.minRequiredSessions || 126) + ' min</span>') +
          kvRow('Data Quality Status', '<span class="mits-ms-badge ' + dqBadgeClass + '">' + UI.escapeHtml(dq.status || 'UNAVAILABLE') + '</span>') +
        '</div>' +
        '<div class="mits-ms-psc-note">' + UI.escapeHtml(reg.explanation || 'Benchmark context unavailable.') + '</div>' +
      '</div>';

    mountEl.innerHTML =
      '<section class="mits-ms-psc-card" aria-label="Price Structure and Volatility Context">' +
        '<div class="mits-ms-psc-header">' +
          '<div class="mits-ms-card-title-group">' +
            '<div class="mits-ms-card-title">PRICE STRUCTURE &amp; VOLATILITY CONTEXT</div>' +
            '<div class="mits-ms-card-subtitle">Factual NSE EOD price structure, ATR volatility reference, and NIFTY 500 regime &middot; EOD Date: <strong class="mits-ms-num">' + UI.escapeHtml(psc.eodDate || 'Unavailable') + '</strong></div>' +
          '</div>' +
          '<div class="mits-ms-psc-badges">' +
            '<span class="mits-ms-badge ' + dqBadgeClass + '">' + UI.escapeHtml(dq.label || 'UNKNOWN') + '</span>' +
            '<span class="mits-ms-badge ' + regBadgeClass + '">' + UI.escapeHtml(reg.label || 'REGIME UNAVAILABLE') + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="mits-ms-psc-body">' +
          warningsHtml +
          '<div id="mits-ms-psc-ladder-slot"></div>' +
          '<div class="mits-ms-psc-grid">' +
            emaHtml +
            dma50Html +
            swHtml +
            resHtml +
            bandHtml +
            regHtml +
          '</div>' +
          '<div class="mits-ms-psc-disclaimer">' +
            '<span>Informational NSE EOD technical context only — not a Buy/Sell recommendation, stop-loss instruction, or profit target.</span>' +
            '<span class="mits-ms-num">EOD As-Of: ' + UI.escapeHtml(psc.eodDate || 'Unavailable') + '</span>' +
          '</div>' +
        '</div>' +
      '</section>';

    renderPriceLadderSvg(mountEl.querySelector('#mits-ms-psc-ladder-slot'), psc);
  }

  function unavailablePanel(title, reason) {
    return (
      '<div class="mits-ms-psc-panel">' +
        '<div class="mits-ms-psc-panel-head">' +
          '<span class="mits-ms-psc-panel-title">' + NS.UI.escapeHtml(title) + '</span>' +
          '<span class="mits-ms-badge mits-ms-badge-watch">Unavailable</span>' +
        '</div>' +
        '<div class="mits-ms-psc-note" style="margin-top:4px;">' + NS.UI.escapeHtml(reason) + '</div>' +
      '</div>'
    );
  }

  NS.PriceStructureWidget = {
    renderCard: renderCard
  };
})(window);
