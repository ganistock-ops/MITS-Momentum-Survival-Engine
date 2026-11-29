/**
 * MITS 360° - Momentum Survival Engine
 * Reusable UI Formatting & Component Helpers
 */
(function (global) {
  'use strict';

  var NS = (global.MITS_MS = global.MITS_MS || {});

  function escapeHtml(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtNum(val, decimals) {
    if (val === null || val === undefined || isNaN(Number(val))) {
      return '<span class="mits-ms-muted" title="Observation unavailable">Unavailable</span>';
    }
    return Number(val).toFixed(decimals === undefined ? 1 : decimals);
  }

  function fmtCurrency(val) {
    if (val === null || val === undefined || isNaN(Number(val))) {
      return '<span class="mits-ms-muted">N/A</span>';
    }
    return '&#8377;' + Number(val).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtSignedPct(val, decimals) {
    if (val === null || val === undefined || isNaN(Number(val))) {
      return '<span class="mits-ms-muted" title="Observation unavailable">Unavailable</span>';
    }
    var n = Number(val);
    var d = decimals === undefined ? 1 : decimals;
    var cls = n > 0 ? 'mits-ms-pos' : n < 0 ? 'mits-ms-neg' : 'mits-ms-sec';
    var sign = n > 0 ? '+' : '';
    return '<span class="' + cls + ' mits-ms-num">' + sign + n.toFixed(d) + '%</span>';
  }

  function fmtRankDelta(delta) {
    if (delta === null || delta === undefined || isNaN(Number(delta))) {
      return '<span class="mits-ms-muted">—</span>';
    }
    var n = Number(delta);
    if (n > 0) return '<span class="mits-ms-pos mits-ms-num">&#9650; +' + n + '</span>';
    if (n < 0) return '<span class="mits-ms-neg mits-ms-num">&#9660; ' + n + '</span>';
    return '<span class="mits-ms-muted mits-ms-num">&#8212; 0</span>';
  }

  function getClassTone(classification) {
    var c = String(classification || '').toLowerCase();
    if (c.indexOf('elite') !== -1) return 'elite';
    if (c.indexOf('strong') !== -1) return 'strong';
    if (c.indexOf('emerging') !== -1) return 'emerging';
    if (c.indexOf('watch') !== -1 || c.indexOf('weakening') !== -1) return 'watch';
    return 'weak';
  }

  function classificationBadge(classification) {
    var tone = getClassTone(classification);
    return '<span class="mits-ms-badge mits-ms-badge-' + tone + '">' + escapeHtml(classification) + '</span>';
  }

  function eligibilityBadge(status) {
    var s = String(status || 'Watch');
    var cls = s === 'Eligible' ? 'elite' : s === 'Watch' ? 'watch' : 'weak';
    return '<span class="mits-ms-badge mits-ms-badge-' + cls + '">' + escapeHtml(s) + '</span>';
  }

  function lifecycleBadge(stage) {
    var st = String(stage || 'EMERGING').toUpperCase();
    return '<span class="mits-ms-badge mits-ms-lc-' + escapeHtml(st) + '">' + escapeHtml(st) + '</span>';
  }

  function scoreColor(score) {
    if (score >= 85) return '#10b981';
    if (score >= 75) return '#14b8a6';
    if (score >= 65) return '#3b82f6';
    if (score >= 50) return '#f59e0b';
    return '#ef4444';
  }

  function scoreCellHtml(score) {
    if (score === null || score === undefined) return '<span class="mits-ms-muted">Unavailable</span>';
    var n = Number(score);
    var color = scoreColor(n);
    return (
      '<div style="display:flex;align-items:center;gap:8px;min-width:96px;">' +
        '<span class="mits-ms-num" style="font-weight:700;color:' + color + ';width:36px;">' + n.toFixed(1) + '</span>' +
        '<div class="mits-ms-bar-track" style="flex:1;height:5px;">' +
          '<div class="mits-ms-bar-fill" style="width:' + Math.min(100, Math.max(0, n)) + '%;background:' + color + ';"></div>' +
        '</div>' +
      '</div>'
    );
  }

  function emptyStateHtml(title, body, actionHtml) {
    return (
      '<div class="mits-ms-empty-state">' +
        '<div style="font-size:14px;font-weight:700;color:var(--mits-text-primary);">' + escapeHtml(title) + '</div>' +
        '<div style="font-size:12.5px;max-width:420px;">' + escapeHtml(body) + '</div>' +
        (actionHtml ? '<div style="margin-top:6px;">' + actionHtml + '</div>' : '') +
      '</div>'
    );
  }

  NS.UI = {
    escapeHtml: escapeHtml,
    fmtNum: fmtNum,
    fmtCurrency: fmtCurrency,
    fmtSignedPct: fmtSignedPct,
    fmtRankDelta: fmtRankDelta,
    classificationBadge: classificationBadge,
    eligibilityBadge: eligibilityBadge,
    lifecycleBadge: lifecycleBadge,
    scoreColor: scoreColor,
    scoreCellHtml: scoreCellHtml,
    emptyStateHtml: emptyStateHtml
  };
})(window);
