/**
 * MITS 360° - Cross-Profile Impulse–Foundation Matrix
 *
 * Strictly Read-Only Analytical Layer:
 * - Compares existing published Swing (2–8W) and Positional (3–12M) Momentum Scores & Ranks.
 * - Uses MITS V1.0 Emerging Momentum threshold (65.0) across both axes—zero score recalculation.
 * - Handles missing, null, or single-profile stocks explicitly as Incomplete Profile Data.
 */
(function (global) {
  'use strict';

  var NS = (global.MITS_MS = global.MITS_MS || {});

  var THRESHOLD_SCORE = 65.0;

  var ZONES = {
    EARLY_IMPULSE: {
      key: 'EARLY_IMPULSE',
      label: 'Early Impulse',
      rule: 'Swing Score >= 65 & Positional Score < 65',
      color: '#14b8a6',
      badgeClass: 'mits-ms-cpm-badge-impulse',
      desc: 'Short-term Swing impulse has crossed above 65 ahead of the slower Positional foundation.'
    },
    STRONG_FOUNDATION: {
      key: 'STRONG_FOUNDATION',
      label: 'Strong Foundation',
      rule: 'Positional Score >= 65 & Swing Score >= 65',
      color: '#10b981',
      badgeClass: 'mits-ms-cpm-badge-foundation',
      desc: 'Qualifying Positional foundation supported by active Swing momentum.'
    },
    SHORT_TERM_CRACKS: {
      key: 'SHORT_TERM_CRACKS',
      label: 'Short-Term Cracks',
      rule: 'Positional Score >= 65 & Swing Score < 65',
      color: '#f59e0b',
      badgeClass: 'mits-ms-cpm-badge-cracks',
      desc: 'Maintains Positional strength (>= 65) while shorter-horizon Swing momentum has slipped below 65.'
    },
    WEAK_BOTH: {
      key: 'WEAK_BOTH',
      label: 'Weak Across Both',
      rule: 'Positional Score < 65 & Swing Score < 65',
      color: '#64748b',
      badgeClass: 'mits-ms-cpm-badge-weak',
      desc: 'Below MITS 65.0 momentum threshold across both Swing and Positional profiles.'
    },
    INCOMPLETE: {
      key: 'INCOMPLETE',
      label: 'Incomplete Profile Data',
      rule: 'Missing or invalid score in one or both profiles',
      color: '#ef4444',
      badgeClass: 'mits-ms-cpm-badge-incomplete',
      desc: 'Cannot be plotted because valid Swing or Positional Momentum Score is unavailable.'
    }
  };

  var matrixState = {
    zoneFilter: 'ALL',
    eligibilityFilter: 'ALL', // 'ALL' | 'ELIGIBLE_BOTH' | 'WATCH_OR_PARTIAL'
    search: '',
    sortKey: 'spread', // 'symbol' | 'swingScore' | 'positionalScore' | 'swingRank' | 'positionalRank' | 'spread' | 'zone'
    sortDir: 'desc',
    page: 1,
    pageSize: 15,
    hoveredSymbol: ''
  };

  function isValidScore(val) {
    return typeof val === 'number' && isFinite(val) && val >= 0 && val <= 100;
  }

  function classifyPair(swingScore, positionalScore) {
    if (!isValidScore(swingScore) || !isValidScore(positionalScore)) {
      return ZONES.INCOMPLETE;
    }
    if (swingScore >= THRESHOLD_SCORE && positionalScore >= THRESHOLD_SCORE) {
      return ZONES.STRONG_FOUNDATION;
    }
    if (swingScore >= THRESHOLD_SCORE && positionalScore < THRESHOLD_SCORE) {
      return ZONES.EARLY_IMPULSE;
    }
    if (positionalScore >= THRESHOLD_SCORE && swingScore < THRESHOLD_SCORE) {
      return ZONES.SHORT_TERM_CRACKS;
    }
    return ZONES.WEAK_BOTH;
  }

  function buildMatrixRecords(dataBundle) {
    if (!dataBundle) return { eodDate: null, records: [], counts: {} };
    var swData = dataBundle.swingRankings || {};
    var poData = dataBundle.positionalRankings || {};
    var swList = Array.isArray(swData.records) ? swData.records : [];
    var poList = Array.isArray(poData.records) ? poData.records : [];

    var eodDate =
      (dataBundle.overview && dataBundle.overview.meta && dataBundle.overview.meta.eodDate) ||
      (swData.meta && swData.meta.eodDate) ||
      (poData.meta && poData.meta.eodDate) ||
      null;

    var bySym = Object.create(null);
    swList.forEach(function (r) {
      if (!r || !r.symbol) return;
      var sym = String(r.symbol).trim().toUpperCase();
      bySym[sym] = { swing: r, positional: null };
    });
    poList.forEach(function (r) {
      if (!r || !r.symbol) return;
      var sym = String(r.symbol).trim().toUpperCase();
      if (!bySym[sym]) bySym[sym] = { swing: null, positional: r };
      else bySym[sym].positional = r;
    });

    var counts = {
      EARLY_IMPULSE: 0,
      STRONG_FOUNDATION: 0,
      SHORT_TERM_CRACKS: 0,
      WEAK_BOTH: 0,
      INCOMPLETE: 0,
      SINGLE_PROFILE: 0
    };

    var records = Object.keys(bySym).sort().map(function (sym) {
      var sw = bySym[sym].swing;
      var po = bySym[sym].positional;
      var ref = sw || po || {};

      var swScore = sw && isValidScore(sw.momentumScore) ? Number(sw.momentumScore) : null;
      var poScore = po && isValidScore(po.momentumScore) ? Number(po.momentumScore) : null;
      var swRank = sw && typeof sw.rank === 'number' && isFinite(sw.rank) ? Number(sw.rank) : null;
      var poRank = po && typeof po.rank === 'number' && isFinite(po.rank) ? Number(po.rank) : null;

      var swElig = sw && sw.eligibilityStatus ? String(sw.eligibilityStatus) : 'Unavailable';
      var poElig = po && po.eligibilityStatus ? String(po.eligibilityStatus) : 'Unavailable';
      var eligibleBoth = swElig === 'Eligible' && poElig === 'Eligible';
      var singleProfileOnly = (swElig === 'Eligible') !== (poElig === 'Eligible');
      if (singleProfileOnly) counts.SINGLE_PROFILE += 1;

      var zone = classifyPair(swScore, poScore);
      counts[zone.key] = (counts[zone.key] || 0) + 1;

      var spread = swScore !== null && poScore !== null ? Math.round((swScore - poScore) * 10) / 10 : null;
      var rankLead = swRank !== null && poRank !== null ? poRank - swRank : null;

      return {
        symbol: sym,
        companyName: ref.companyName || sym,
        sector: ref.sector || 'Unavailable',
        swingScore: swScore,
        positionalScore: poScore,
        swingRank: swRank,
        positionalRank: poRank,
        swingEligibility: swElig,
        positionalEligibility: poElig,
        eligibleBoth: eligibleBoth,
        singleProfileOnly: singleProfileOnly,
        spread: spread,
        rankLead: rankLead,
        zoneKey: zone.key,
        zoneLabel: zone.label,
        zoneColor: zone.color,
        badgeClass: zone.badgeClass,
        eodDate: eodDate
      };
    });

    return {
      eodDate: eodDate,
      records: records,
      counts: counts
    };
  }

  function sortRecords(records, key, dir) {
    var factor = dir === 'desc' ? -1 : 1;
    return records.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'symbol' || key === 'zone') {
        av = key === 'symbol' ? a.symbol : a.zoneLabel;
        bv = key === 'symbol' ? b.symbol : b.zoneLabel;
        if (av < bv) return -1 * factor;
        if (av > bv) return 1 * factor;
        return 0;
      }
      av = a[key];
      bv = b[key];
      var aMissing = av === null || av === undefined || !isFinite(av);
      var bMissing = bv === null || bv === undefined || !isFinite(bv);
      if (aMissing && bMissing) return a.symbol < b.symbol ? -1 : 1;
      if (aMissing) return 1;
      if (bMissing) return -1;
      if (av < bv) return -1 * factor;
      if (av > bv) return 1 * factor;
      return a.symbol < b.symbol ? -1 : 1;
    });
  }

  function filterRecords(records, state) {
    var q = String(state.search || '').trim().toLowerCase();
    return records.filter(function (r) {
      if (state.zoneFilter && state.zoneFilter !== 'ALL' && r.zoneKey !== state.zoneFilter) {
        return false;
      }
      if (state.eligibilityFilter === 'ELIGIBLE_BOTH' && !r.eligibleBoth) {
        return false;
      }
      if (state.eligibilityFilter === 'WATCH_OR_PARTIAL' && r.eligibleBoth) {
        return false;
      }
      if (q) {
        if (r.symbol.toLowerCase().indexOf(q) === -1 && r.companyName.toLowerCase().indexOf(q) === -1 && r.sector.toLowerCase().indexOf(q) === -1) {
          return false;
        }
      }
      return true;
    });
  }

  function renderDetailCardHtml(rec, eodDate, UI) {
    if (!rec) {
      return (
        '<div class="mits-ms-cpm-detail">' +
          '<div style="color:var(--mits-text-muted);font-size:12.5px;">Hover or select any stock dot on the matrix to inspect its Swing vs. Positional scores, ranks, and EOD date.</div>' +
        '</div>'
      );
    }
    var starHtml = NS.WatchlistAlerts
      ? NS.WatchlistAlerts.starButtonHtml(rec.symbol, { companyName: rec.companyName })
      : '';
    var eligSummary = rec.eligibleBoth
      ? '<span class="mits-ms-badge mits-ms-badge-elite">Dual Eligible</span>'
      : rec.singleProfileOnly
        ? '<span class="mits-ms-badge mits-ms-badge-watch">Single-Profile Eligible</span>'
        : '<span class="mits-ms-badge mits-ms-badge-watch">Watch / Non-Eligible</span>';

    return (
      '<div class="mits-ms-cpm-detail">' +
        '<div>' +
          '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:10px;">' +
            '<div>' +
              '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
                starHtml +
                '<strong style="font-size:18px;color:var(--mits-text-primary);">' + UI.escapeHtml(rec.symbol) + '</strong>' +
                '<span class="mits-ms-badge ' + rec.badgeClass + '">' + UI.escapeHtml(rec.zoneLabel) + '</span>' +
              '</div>' +
              '<div style="font-size:12px;color:var(--mits-text-secondary);margin-top:3px;">' + UI.escapeHtml(rec.companyName) + ' &middot; ' + UI.escapeHtml(rec.sector) + '</div>' +
            '</div>' +
            eligSummary +
          '</div>' +

          '<div class="mits-ms-cpm-detail-rows">' +
            '<div class="mits-ms-cpm-detail-row"><span class="mits-ms-muted">Swing Score (2-8W)</span><strong class="mits-ms-num" style="color:' + (rec.swingScore != null ? UI.scoreColor(rec.swingScore) : 'var(--mits-text-muted)') + ';">' + (rec.swingScore != null ? rec.swingScore.toFixed(1) : 'Unavailable') + '</strong></div>' +
            '<div class="mits-ms-cpm-detail-row"><span class="mits-ms-muted">Positional Score (3-12M)</span><strong class="mits-ms-num" style="color:' + (rec.positionalScore != null ? UI.scoreColor(rec.positionalScore) : 'var(--mits-text-muted)') + ';">' + (rec.positionalScore != null ? rec.positionalScore.toFixed(1) : 'Unavailable') + '</strong></div>' +
            '<div class="mits-ms-cpm-detail-row"><span class="mits-ms-muted">Swing Rank / Positional Rank</span><span class="mits-ms-num"><strong>' + (rec.swingRank != null ? '#' + rec.swingRank : 'N/A') + '</strong> vs <strong>' + (rec.positionalRank != null ? '#' + rec.positionalRank : 'N/A') + '</strong></span></div>' +
            '<div class="mits-ms-cpm-detail-row"><span class="mits-ms-muted">Profile Spread (Swing - Pos)</span><span class="mits-ms-num ' + (rec.spread > 0 ? 'mits-ms-pos' : rec.spread < 0 ? 'mits-ms-neg' : '') + '"><strong>' + (rec.spread != null ? (rec.spread > 0 ? '+' : '') + rec.spread.toFixed(1) : 'Unavailable') + '</strong></span></div>' +
            '<div class="mits-ms-cpm-detail-row"><span class="mits-ms-muted">Eligibility (SW / PO)</span><span class="mits-ms-num">' + UI.escapeHtml(rec.swingEligibility) + ' / ' + UI.escapeHtml(rec.positionalEligibility) + '</span></div>' +
            '<div class="mits-ms-cpm-detail-row" style="border-bottom:none;"><span class="mits-ms-muted">Completed NSE EOD Date</span><span class="mits-ms-num">' + UI.escapeHtml(eodDate || 'Unavailable') + '</span></div>' +
          '</div>' +
        '</div>' +
        '<button type="button" class="mits-ms-btn mits-ms-btn-primary mits-ms-btn-sm" id="mits-ms-cpm-open-dd" data-sym="' + UI.escapeHtml(rec.symbol) + '">Open Stock Deep Dive &rarr;</button>' +
      '</div>'
    );
  }

  function renderPage(viewport, context) {
    if (!viewport) return;
    var UI = NS.UI;
    var bundle = context && context.dataBundle;
    var onNavigate = (context && context.onNavigate) || function () {};

    if (!bundle || !bundle.swingRankings || !bundle.positionalRankings) {
      viewport.innerHTML = UI.emptyStateHtml(
        'Cross-Profile Matrix Data Unavailable',
        'Published Swing and Positional ranking feeds are required to build the Cross-Profile Impulse-Foundation Matrix.',
        ''
      );
      return;
    }

    var built = buildMatrixRecords(bundle);
    var records = built.records;
    var counts = built.counts;
    var eodDate = built.eodDate;

    if (records.length === 0) {
      viewport.innerHTML = UI.emptyStateHtml(
        'No stocks available in Cross-Profile Matrix',
        'Zero valid records were found across the published Swing and Positional ranking datasets.',
        ''
      );
      return;
    }

    var filtered = filterRecords(records, matrixState);
    var sorted = sortRecords(filtered, matrixState.sortKey, matrixState.sortDir);
    var totalFiltered = sorted.length;
    var pageSize = matrixState.pageSize || 15;
    var totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
    var currentPage = Math.min(Math.max(1, matrixState.page || 1), totalPages);
    var startIdx = (currentPage - 1) * pageSize;
    var pageRows = sorted.slice(startIdx, startIdx + pageSize);

    var filteredSet = Object.create(null);
    filtered.forEach(function (r) { filteredSet[r.symbol] = true; });

    var defaultRec = sorted[0] || records[0];
    var activeDetailRec = records.find(function (r) { return r.symbol === matrixState.hoveredSymbol; }) || defaultRec;
    if (activeDetailRec) matrixState.hoveredSymbol = activeDetailRec.symbol;

    // SVG Scatter Geometry (X = Positional 0..100, Y = Swing 0..100)
    var W = 820, H = 430, padL = 56, padR = 24, padT = 26, padB = 46;
    var plotW = W - padL - padR;
    var plotH = H - padT - padB;
    function xAt(posScore) { return padL + (posScore / 100) * plotW; }
    function yAt(swScore) { return padT + (1 - swScore / 100) * plotH; }

    var xCut = xAt(THRESHOLD_SCORE);
    var yCut = yAt(THRESHOLD_SCORE);

    var ticks = [0, 25, 50, 65, 75, 100];
    var gridHtml = ticks.map(function (t) {
      var gx = xAt(t).toFixed(1);
      var gy = yAt(t).toFixed(1);
      var isThresh = t === THRESHOLD_SCORE;
      return (
        '<line x1="' + gx + '" y1="' + padT + '" x2="' + gx + '" y2="' + (H - padB) + '" stroke="' + (isThresh ? 'rgba(226,232,240,0.34)' : 'rgba(148,163,184,0.1)') + '" stroke-dasharray="' + (isThresh ? '5 4' : '2 3') + '"/>' +
        '<text x="' + gx + '" y="' + (H - padB + 16) + '" text-anchor="middle" fill="' + (isThresh ? '#eef2f8' : '#6e809b') + '" font-size="10" font-weight="' + (isThresh ? '700' : '500') + '" font-family="JetBrains Mono, monospace">' + t + '</text>' +
        '<line x1="' + padL + '" y1="' + gy + '" x2="' + (W - padR) + '" y2="' + gy + '" stroke="' + (isThresh ? 'rgba(226,232,240,0.34)' : 'rgba(148,163,184,0.1)') + '" stroke-dasharray="' + (isThresh ? '5 4' : '2 3') + '"/>' +
        '<text x="' + (padL - 8) + '" y="' + (Number(gy) + 3.5).toFixed(1) + '" text-anchor="end" fill="' + (isThresh ? '#eef2f8' : '#6e809b') + '" font-size="10" font-weight="' + (isThresh ? '700' : '500') + '" font-family="JetBrains Mono, monospace">' + t + '</text>'
      );
    }).join('');

    // Four quadrant backgrounds separated at (65, 65)
    var quadHtml =
      '<rect x="' + padL + '" y="' + padT + '" width="' + (xCut - padL).toFixed(1) + '" height="' + (yCut - padT).toFixed(1) + '" fill="rgba(20, 184, 166, 0.08)"/>' +
      '<rect x="' + xCut.toFixed(1) + '" y="' + padT + '" width="' + (W - padR - xCut).toFixed(1) + '" height="' + (yCut - padT).toFixed(1) + '" fill="rgba(16, 185, 129, 0.09)"/>' +
      '<rect x="' + xCut.toFixed(1) + '" y="' + yCut.toFixed(1) + '" width="' + (W - padR - xCut).toFixed(1) + '" height="' + (H - padB - yCut).toFixed(1) + '" fill="rgba(245, 158, 11, 0.07)"/>' +
      '<rect x="' + padL + '" y="' + yCut.toFixed(1) + '" width="' + (xCut - padL).toFixed(1) + '" height="' + (H - padB - yCut).toFixed(1) + '" fill="rgba(148, 163, 184, 0.04)"/>' +
      '<line x1="' + xAt(0).toFixed(1) + '" y1="' + yAt(0).toFixed(1) + '" x2="' + xAt(100).toFixed(1) + '" y2="' + yAt(100).toFixed(1) + '" stroke="rgba(148,163,184,0.22)" stroke-dasharray="4 4"/>' +
      '<text x="' + (padL + 10) + '" y="' + (padT + 16) + '" fill="#2dd4bf" font-size="10.5" font-weight="700">EARLY IMPULSE (SW &ge; 65, PO &lt; 65)</text>' +
      '<text x="' + (W - padR - 10) + '" y="' + (padT + 16) + '" text-anchor="end" fill="#34d399" font-size="10.5" font-weight="700">STRONG FOUNDATION (BOTH &ge; 65)</text>' +
      '<text x="' + (W - padR - 10) + '" y="' + (H - padB - 10) + '" text-anchor="end" fill="#fbbf24" font-size="10.5" font-weight="700">SHORT-TERM CRACKS (PO &ge; 65, SW &lt; 65)</text>' +
      '<text x="' + (padL + 10) + '" y="' + (H - padB - 10) + '" fill="#94a3b8" font-size="10.5" font-weight="600">WEAK ACROSS BOTH (&lt; 65)</text>';

    // Plot valid dots (plot Weak first, then higher-interest zones on top, and active selected dot last)
    var plottable = records.filter(function (r) { return r.zoneKey !== 'INCOMPLETE'; });
    var activeMatchDot = null;
    var dotsHtml = plottable.map(function (r) {
      var isMatched = Boolean(filteredSet[r.symbol]);
      var isActive = activeDetailRec && activeDetailRec.symbol === r.symbol;
      var cx = xAt(r.positionalScore).toFixed(1);
      var cy = yAt(r.swingScore).toFixed(1);
      var radius = isActive ? 6.5 : isMatched ? 4.3 : 3.0;
      var opacity = isActive ? '1.0' : isMatched ? '0.84' : '0.13';
      var stroke = isActive ? '#ffffff' : (!r.eligibleBoth ? '#fde68a' : '#0b111e');
      var strokeW = isActive ? '2.0' : (!r.eligibleBoth ? '1.2' : '0.8');
      var el = '<circle class="mits-ms-cpm-dot" data-cpm-dot="' + UI.escapeHtml(r.symbol) + '" cx="' + cx + '" cy="' + cy + '" r="' + radius + '" fill="' + r.zoneColor + '" fill-opacity="' + opacity + '" stroke="' + stroke + '" stroke-width="' + strokeW + '"/>';
      if (isActive) {
        activeMatchDot = '<circle cx="' + cx + '" cy="' + cy + '" r="10.5" fill="none" stroke="' + r.zoneColor + '" stroke-opacity="0.65" stroke-width="1.5"/>' + el;
        return '';
      }
      return el;
    }).join('') + (activeMatchDot || '');

    var cols = [
      { key: 'symbol', label: 'Symbol', align: 'left' },
      { key: 'swingScore', label: 'Swing Score', align: 'right' },
      { key: 'positionalScore', label: 'Positional Score', align: 'right' },
      { key: 'swingRank', label: 'Swing Rank', align: 'right' },
      { key: 'positionalRank', label: 'Positional Rank', align: 'right' },
      { key: 'spread', label: 'Spread (SW-PO)', align: 'right' },
      { key: 'zone', label: 'Classification', align: 'left' }
    ];

    var theadHtml = '<th style="width:38px;text-align:center;" title="Watchlist">&#9733;</th>' + cols.map(function (c) {
      var isSorted = matrixState.sortKey === c.key;
      var arrow = isSorted ? (matrixState.sortDir === 'asc' ? ' &#9650;' : ' &#9660;') : '';
      return '<th class="is-sortable ' + (isSorted ? 'is-sorted ' : '') + (c.align === 'right' ? 'mits-ms-th-right' : '') + '" data-cpm-sort="' + c.key + '">' +
        UI.escapeHtml(c.label) + arrow +
      '</th>';
    }).join('');

    var tbodyHtml = pageRows.length === 0
      ? '<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--mits-text-muted);">No stocks match the selected Cross-Profile filters.</td></tr>'
      : pageRows.map(function (r) {
          var starHtml = NS.WatchlistAlerts ? NS.WatchlistAlerts.starButtonHtml(r.symbol, { companyName: r.companyName }) : '';
          var swBadge = r.swingScore != null
            ? '<span class="mits-ms-num" style="font-weight:700;color:' + UI.scoreColor(r.swingScore) + ';">' + r.swingScore.toFixed(1) + '</span>'
            : '<span class="mits-ms-muted">N/A</span>';
          var poBadge = r.positionalScore != null
            ? '<span class="mits-ms-num" style="font-weight:700;color:' + UI.scoreColor(r.positionalScore) + ';">' + r.positionalScore.toFixed(1) + '</span>'
            : '<span class="mits-ms-muted">N/A</span>';
          var spreadHtml = r.spread != null
            ? '<span class="mits-ms-num ' + (r.spread > 0 ? 'mits-ms-pos' : r.spread < 0 ? 'mits-ms-neg' : 'mits-ms-muted') + '">' + (r.spread > 0 ? '+' : '') + r.spread.toFixed(1) + '</span>'
            : '<span class="mits-ms-muted">N/A</span>';

          return '<tr class="is-clickable" data-cpm-row="' + UI.escapeHtml(r.symbol) + '">' +
            '<td style="text-align:center;">' + starHtml + '</td>' +
            '<td><strong>' + UI.escapeHtml(r.symbol) + '</strong> ' + (!r.eligibleBoth ? '<span class="mits-ms-badge mits-ms-badge-watch" style="font-size:10px;padding:1px 5px;">' + (r.singleProfileOnly ? '1P Only' : 'Watch') + '</span>' : '') + '<div class="mits-ms-stock-name">' + UI.escapeHtml(r.companyName) + ' &middot; ' + UI.escapeHtml(r.sector) + '</div></td>' +
            '<td class="mits-ms-td-right">' + swBadge + '</td>' +
            '<td class="mits-ms-td-right">' + poBadge + '</td>' +
            '<td class="mits-ms-td-right mits-ms-num">' + (r.swingRank != null ? '#' + r.swingRank : '<span class="mits-ms-muted">—</span>') + '</td>' +
            '<td class="mits-ms-td-right mits-ms-num">' + (r.positionalRank != null ? '#' + r.positionalRank : '<span class="mits-ms-muted">—</span>') + '</td>' +
            '<td class="mits-ms-td-right">' + spreadHtml + '</td>' +
            '<td><span class="mits-ms-badge ' + r.badgeClass + '">' + UI.escapeHtml(r.zoneLabel) + '</span></td>' +
          '</tr>';
        }).join('');

    viewport.innerHTML =
      '<div class="mits-ms-page">' +
        '<div class="mits-ms-cpm-method">' +
          '<strong>Classification Methodology (Read-Only V1.0 Threshold = 65.0):</strong> Compares published <strong>Swing (2-8W)</strong> vs. <strong>Positional (3-12M)</strong> scores as of NSE EOD <strong class="mits-ms-num">' + UI.escapeHtml(eodDate || 'Unavailable') + '</strong> without altering underlying rankings. ' +
          '<strong>Early Impulse:</strong> Swing &ge; 65 &amp; Positional &lt; 65 &middot; ' +
          '<strong>Strong Foundation:</strong> Both &ge; 65 &middot; ' +
          '<strong>Short-Term Cracks:</strong> Positional &ge; 65 &amp; Swing &lt; 65 &middot; ' +
          '<strong>Weak Across Both:</strong> Both &lt; 65. Analytical classification only &mdash; not a Buy/Sell recommendation.' +
        '</div>' +

        '<div class="mits-ms-cpm-kpis">' +
          ['EARLY_IMPULSE', 'STRONG_FOUNDATION', 'SHORT_TERM_CRACKS', 'WEAK_BOTH'].map(function (zk) {
            var z = ZONES[zk];
            var isSel = matrixState.zoneFilter === zk;
            return '<button type="button" class="mits-ms-cpm-kpi' + (isSel ? ' is-selected' : '') + '" data-cpm-zone-btn="' + zk + '">' +
              '<span class="mits-ms-cpm-kpi-label" style="color:' + z.color + ';">' + UI.escapeHtml(z.label) + '</span>' +
              '<span class="mits-ms-cpm-kpi-val">' + (counts[zk] || 0) + '</span>' +
              '<span class="mits-ms-cpm-kpi-rule">' + UI.escapeHtml(z.rule) + '</span>' +
            '</button>';
          }).join('') +
        '</div>' +

        '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header">' +
            '<div class="mits-ms-card-title-group">' +
              '<div class="mits-ms-card-title">Cross-Profile Impulse-Foundation Scatter Matrix</div>' +
              '<div class="mits-ms-card-subtitle">' + plottable.length + ' plotted NIFTY 500 stocks (' + totalFiltered + ' highlighted) &middot; Hover dot to inspect &middot; Click dot for Stock Deep Dive</div>' +
            '</div>' +
            '<span class="mits-ms-badge mits-ms-badge-elite">NSE EOD ' + UI.escapeHtml(eodDate || 'Unavailable') + '</span>' +
          '</div>' +
          '<div class="mits-ms-card-body">' +
            '<div class="mits-ms-cpm-grid">' +
              '<div>' +
                '<div class="mits-ms-cpm-canvas-wrap" id="mits-ms-cpm-svg-wrap">' +
                  '<svg class="mits-ms-cpm-svg" id="mits-ms-cpm-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Cross-Profile Impulse Foundation Scatter Matrix">' +
                    quadHtml +
                    gridHtml +
                    dotsHtml +
                    '<text x="' + (padL + plotW / 2).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle" fill="#9fb0c8" font-size="11" font-weight="600">Positional Strength Score (3-12M) &rarr;</text>' +
                    '<text x="16" y="' + (padT + plotH / 2).toFixed(1) + '" text-anchor="middle" fill="#9fb0c8" font-size="11" font-weight="600" transform="rotate(-90 16 ' + (padT + plotH / 2).toFixed(1) + ')">Swing Momentum Score (2-8W) &rarr;</text>' +
                  '</svg>' +
                  '<div class="mits-ms-tooltip" id="mits-ms-cpm-tip"></div>' +
                '</div>' +
                '<div class="mits-ms-cpm-legend">' +
                  '<span class="mits-ms-cpm-leg-item"><span class="mits-ms-cpm-leg-dot" style="background:#14b8a6;"></span>Early Impulse</span>' +
                  '<span class="mits-ms-cpm-leg-item"><span class="mits-ms-cpm-leg-dot" style="background:#10b981;"></span>Strong Foundation</span>' +
                  '<span class="mits-ms-cpm-leg-item"><span class="mits-ms-cpm-leg-dot" style="background:#f59e0b;"></span>Short-Term Cracks</span>' +
                  '<span class="mits-ms-cpm-leg-item"><span class="mits-ms-cpm-leg-dot" style="background:#64748b;"></span>Weak Across Both</span>' +
                  (counts.INCOMPLETE > 0 ? '<span class="mits-ms-cpm-leg-item" style="color:#fca5a5;">Incomplete excluded from plot: ' + counts.INCOMPLETE + '</span>' : '') +
                '</div>' +
              '</div>' +
              '<div id="mits-ms-cpm-detail-slot">' +
                renderDetailCardHtml(activeDetailRec, eodDate, UI) +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="mits-ms-toolbar">' +
          '<div class="mits-ms-filter-group">' +
            '<input type="text" id="mits-ms-cpm-search" class="mits-ms-input mits-ms-input-plain" style="width:195px;" placeholder="Filter symbol or sector..." value="' + UI.escapeHtml(matrixState.search) + '" />' +
            '<select id="mits-ms-cpm-zone" class="mits-ms-select">' +
              '<option value="ALL"' + (matrixState.zoneFilter === 'ALL' ? ' selected' : '') + '>All Zones (' + records.length + ')</option>' +
              '<option value="EARLY_IMPULSE"' + (matrixState.zoneFilter === 'EARLY_IMPULSE' ? ' selected' : '') + '>Early Impulse (' + (counts.EARLY_IMPULSE || 0) + ')</option>' +
              '<option value="STRONG_FOUNDATION"' + (matrixState.zoneFilter === 'STRONG_FOUNDATION' ? ' selected' : '') + '>Strong Foundation (' + (counts.STRONG_FOUNDATION || 0) + ')</option>' +
              '<option value="SHORT_TERM_CRACKS"' + (matrixState.zoneFilter === 'SHORT_TERM_CRACKS' ? ' selected' : '') + '>Short-Term Cracks (' + (counts.SHORT_TERM_CRACKS || 0) + ')</option>' +
              '<option value="WEAK_BOTH"' + (matrixState.zoneFilter === 'WEAK_BOTH' ? ' selected' : '') + '>Weak Across Both (' + (counts.WEAK_BOTH || 0) + ')</option>' +
              (counts.INCOMPLETE > 0 ? '<option value="INCOMPLETE"' + (matrixState.zoneFilter === 'INCOMPLETE' ? ' selected' : '') + '>Incomplete Profile Data (' + counts.INCOMPLETE + ')</option>' : '') +
            '</select>' +
            '<select id="mits-ms-cpm-elig" class="mits-ms-select">' +
              '<option value="ALL"' + (matrixState.eligibilityFilter === 'ALL' ? ' selected' : '') + '>All Tracked Profiles</option>' +
              '<option value="ELIGIBLE_BOTH"' + (matrixState.eligibilityFilter === 'ELIGIBLE_BOTH' ? ' selected' : '') + '>Dual Eligible Only</option>' +
              '<option value="WATCH_OR_PARTIAL"' + (matrixState.eligibilityFilter === 'WATCH_OR_PARTIAL' ? ' selected' : '') + '>Watch / Single-Profile Only</option>' +
            '</select>' +
          '</div>' +
          '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-cpm-reset">Reset Filters</button>' +
        '</div>' +

        '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header">' +
            '<div class="mits-ms-card-title-group">' +
              '<div class="mits-ms-card-title">Cross-Profile Stock Comparison Table (' + totalFiltered + ')</div>' +
              '<div class="mits-ms-card-subtitle">Click column headers to sort &middot; Click any stock row for Deep Dive</div>' +
            '</div>' +
          '</div>' +
          '<div class="mits-ms-table-wrap"><table class="mits-ms-table">' +
            '<thead><tr>' + theadHtml + '</tr></thead>' +
            '<tbody>' + tbodyHtml + '</tbody>' +
          '</table></div>' +
          '<div class="mits-ms-pagination">' +
            '<div>Showing <strong class="mits-ms-num">' + (totalFiltered ? startIdx + 1 : 0) + '-' + Math.min(startIdx + pageSize, totalFiltered) + '</strong> of <strong class="mits-ms-num">' + totalFiltered + '</strong> stocks</div>' +
            '<div style="display:flex;align-items:center;gap:8px;">' +
              '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-cpm-prev" ' + (currentPage <= 1 ? 'disabled style="opacity:0.45;cursor:not-allowed;"' : '') + '>Prev</button>' +
              '<span class="mits-ms-num">Page ' + currentPage + ' / ' + totalPages + '</span>' +
              '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-cpm-next" ' + (currentPage >= totalPages ? 'disabled style="opacity:0.45;cursor:not-allowed;"' : '') + '>Next</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    // Wire KPI cards
    viewport.querySelectorAll('[data-cpm-zone-btn]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var zk = btn.getAttribute('data-cpm-zone-btn');
        matrixState.zoneFilter = matrixState.zoneFilter === zk ? 'ALL' : zk;
        matrixState.page = 1;
        renderPage(viewport, context);
      });
    });

    // Wire filters & reset
    var searchEl = viewport.querySelector('#mits-ms-cpm-search');
    if (searchEl) {
      searchEl.addEventListener('input', function (e) {
        matrixState.search = e.target.value;
        matrixState.page = 1;
        renderPage(viewport, context);
        var refocused = viewport.querySelector('#mits-ms-cpm-search');
        if (refocused) {
          refocused.focus();
          refocused.setSelectionRange(refocused.value.length, refocused.value.length);
        }
      });
    }
    viewport.querySelector('#mits-ms-cpm-zone').addEventListener('change', function (e) {
      matrixState.zoneFilter = e.target.value;
      matrixState.page = 1;
      renderPage(viewport, context);
    });
    viewport.querySelector('#mits-ms-cpm-elig').addEventListener('change', function (e) {
      matrixState.eligibilityFilter = e.target.value;
      matrixState.page = 1;
      renderPage(viewport, context);
    });
    viewport.querySelector('#mits-ms-cpm-reset').addEventListener('click', function () {
      matrixState.zoneFilter = 'ALL';
      matrixState.eligibilityFilter = 'ALL';
      matrixState.search = '';
      matrixState.sortKey = 'spread';
      matrixState.sortDir = 'desc';
      matrixState.page = 1;
      renderPage(viewport, context);
    });

    // Wire table sorting & pagination & rows
    viewport.querySelectorAll('th[data-cpm-sort]').forEach(function (th) {
      th.addEventListener('click', function () {
        var k = th.getAttribute('data-cpm-sort');
        if (matrixState.sortKey === k) {
          matrixState.sortDir = matrixState.sortDir === 'desc' ? 'asc' : 'desc';
        } else {
          matrixState.sortKey = k;
          matrixState.sortDir = (k === 'symbol' || k === 'swingRank' || k === 'positionalRank') ? 'asc' : 'desc';
        }
        matrixState.page = 1;
        renderPage(viewport, context);
      });
    });
    var prevBtn = viewport.querySelector('#mits-ms-cpm-prev');
    var nextBtn = viewport.querySelector('#mits-ms-cpm-next');
    if (prevBtn && currentPage > 1) {
      prevBtn.addEventListener('click', function () { matrixState.page = currentPage - 1; renderPage(viewport, context); });
    }
    if (nextBtn && currentPage < totalPages) {
      nextBtn.addEventListener('click', function () { matrixState.page = currentPage + 1; renderPage(viewport, context); });
    }
    viewport.querySelectorAll('tr[data-cpm-row]').forEach(function (tr) {
      tr.addEventListener('click', function () {
        onNavigate('deep-dive', { symbol: tr.getAttribute('data-cpm-row') });
      });
    });

    // Wire Detail Card Deep Dive button & star buttons
    function bindDetailButton() {
      var ddBtn = viewport.querySelector('#mits-ms-cpm-open-dd');
      if (ddBtn) {
        ddBtn.addEventListener('click', function () {
          onNavigate('deep-dive', { symbol: ddBtn.getAttribute('data-sym') });
        });
      }
      if (NS.WatchlistAlerts) NS.WatchlistAlerts.wireStarButtons(viewport);
    }
    bindDetailButton();

    // Wire SVG dot hover (tooltip + detail update) & click (Deep Dive)
    var svgWrap = viewport.querySelector('#mits-ms-cpm-svg-wrap');
    var tip = viewport.querySelector('#mits-ms-cpm-tip');
    var detailSlot = viewport.querySelector('#mits-ms-cpm-detail-slot');
    var bySymMap = Object.create(null);
    records.forEach(function (r) { bySymMap[r.symbol] = r; });

    function placeTip(e) {
      if (!svgWrap || !tip) return;
      var rect = svgWrap.getBoundingClientRect();
      var x = e.clientX - rect.left + 12;
      var y = e.clientY - rect.top - 12;
      if (x + 190 > rect.width) x = x - 200;
      x = Math.max(8, Math.min(rect.width - 190, x));
      y = Math.max(8, Math.min(rect.height - 85, y));
      tip.style.left = x + 'px';
      tip.style.top = y + 'px';
    }

    viewport.querySelectorAll('[data-cpm-dot]').forEach(function (dot) {
      var sym = dot.getAttribute('data-cpm-dot');
      var rec = bySymMap[sym];
      if (!rec) return;
      dot.addEventListener('mouseenter', function (e) {
        matrixState.hoveredSymbol = sym;
        if (detailSlot) {
          detailSlot.innerHTML = renderDetailCardHtml(rec, eodDate, UI);
          bindDetailButton();
        }
        if (tip) {
          tip.innerHTML =
            '<div style="font-weight:700;margin-bottom:3px;">' + UI.escapeHtml(rec.symbol) + ' &middot; ' + UI.escapeHtml(rec.zoneLabel) + '</div>' +
            '<div>Swing: <strong class="mits-ms-num">' + rec.swingScore.toFixed(1) + '</strong> (#' + (rec.swingRank != null ? rec.swingRank : 'N/A') + ')</div>' +
            '<div>Positional: <strong class="mits-ms-num">' + rec.positionalScore.toFixed(1) + '</strong> (#' + (rec.positionalRank != null ? rec.positionalRank : 'N/A') + ')</div>' +
            '<div style="font-size:10.5px;color:var(--mits-text-muted);margin-top:2px;">EOD: ' + UI.escapeHtml(eodDate || '') + ' &middot; Click for Deep Dive</div>';
          tip.classList.add('is-visible');
          placeTip(e);
        }
      });
      dot.addEventListener('mousemove', placeTip);
      dot.addEventListener('mouseleave', function () {
        if (tip) tip.classList.remove('is-visible');
      });
      dot.addEventListener('click', function () {
        onNavigate('deep-dive', { symbol: sym });
      });
    });
  }

  var api = {
    THRESHOLD_SCORE: THRESHOLD_SCORE,
    ZONES: ZONES,
    classifyPair: classifyPair,
    buildMatrixRecords: buildMatrixRecords,
    sortRecords: sortRecords,
    filterRecords: filterRecords,
    renderPage: renderPage,
    _resetStateForTest: function () {
      matrixState.zoneFilter = 'ALL';
      matrixState.eligibilityFilter = 'ALL';
      matrixState.search = '';
      matrixState.sortKey = 'spread';
      matrixState.sortDir = 'desc';
      matrixState.page = 1;
      matrixState.hoveredSymbol = '';
    }
  };

  NS.CrossProfileMatrix = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
