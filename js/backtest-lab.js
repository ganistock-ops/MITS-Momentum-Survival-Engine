/**
 * MITS 360° - Backtest Lab Phase 2 UI Controller
 * Consumes genuine Python Backtesting Engine outputs from:
 *   1) Local Python API (`POST /api/backtest/run` via `scripts/serve_dashboard.py`), or
 *   2) Pre-computed Python preset artifacts (`./data/backtests/runs_index.json` + `<runId>.json`).
 * Never fabricates or approximates performance results in browser JavaScript.
 */
(function (global) {
  'use strict';

  var NS = (global.MITS_MS = global.MITS_MS || {});

  var DEFAULT_CONFIG = {
    strategy: 'MITS V1.0 Composite Momentum',
    profile: 'swing',
    portfolioSize: '20 Equal-Weighted Stocks',
    rebalance: 'Weekly (Friday EOD)',
    benchmark: 'NIFTY 500 TRI',
    costBps: '15',
    startDate: '',
    endDate: ''
  };

  var btState = {
    execStatus: 'Ready', // Ready | Validating Historical Data | Loading Preset | Running Backtest | Completed | Configuration Pending | Failed | Insufficient Historical Data
    errorMessage: '',
    infoMessage: '',
    resultSource: '',
    activeTab: 'performance', // performance | trades | holdings | monthly | quality
    runsIndex: null,
    presetCache: {},
    activeResult: null,
    initialized: false,
    abortCtrl: null
  };

  function isLocalEnvironment() {
    return /^(localhost|127\.0\.0\.1)$/i.test(global.location.hostname || '');
  }

  function cloneDefaults() {
    return Object.assign({}, DEFAULT_CONFIG);
  }

  function fetchJsonNoCache(url, signal) {
    return global.fetch(url + (url.indexOf('?') === -1 ? '?' : '&') + 't=' + Date.now(), {
      cache: 'no-store',
      signal: signal
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  function fmtNum(val, decimals, suffix) {
    if (val === null || val === undefined || isNaN(Number(val))) {
      return '<span class="mits-ms-muted">N/A</span>';
    }
    var n = Number(val);
    var d = decimals === undefined ? 2 : decimals;
    return '<span class="mits-ms-num">' + n.toFixed(d) + (suffix || '') + '</span>';
  }

  function fmtSigned(val, decimals, suffix) {
    if (val === null || val === undefined || isNaN(Number(val))) {
      return '<span class="mits-ms-muted">N/A</span>';
    }
    var n = Number(val);
    var d = decimals === undefined ? 2 : decimals;
    var sign = n > 0 ? '+' : '';
    var cls = n > 0 ? 'mits-ms-pos' : (n < 0 ? 'mits-ms-neg' : 'mits-ms-sec');
    return '<span class="' + cls + ' mits-ms-num">' + sign + n.toFixed(d) + (suffix || '') + '</span>';
  }

  function fmtRupees(val) {
    if (val === null || val === undefined || isNaN(Number(val))) {
      return '<span class="mits-ms-muted">N/A</span>';
    }
    return '<span class="mits-ms-num">&#8377;' + Number(val).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '</span>';
  }

  function kpiBox(label, valueHtml, subtext, tone) {
    var col = tone === 'pos' ? 'var(--mits-emerald)' : tone === 'neg' ? 'var(--mits-red)' : (tone === 'warn' ? '#fde68a' : 'var(--mits-text-primary)');
    return (
      '<div class="mits-ms-kpi-card">' +
        '<div class="mits-ms-kpi-label">' + NS.UI.escapeHtml(label) + '</div>' +
        '<div class="mits-ms-kpi-value" style="font-size:20px;color:' + col + ';">' + valueHtml + '</div>' +
        '<div class="mits-ms-kpi-sub">' + NS.UI.escapeHtml(subtext) + '</div>' +
      '</div>'
    );
  }

  function parseCostBps(rawCost) {
    var s = String(rawCost === undefined || rawCost === null ? '' : rawCost).trim();
    if (s === '') return NaN;
    return Number(s);
  }

  function configsMatch(cfg, resCfg, opts) {
    if (!cfg || !resCfg) return false;
    var reqCost = parseCostBps(cfg.costBps);
    if (isNaN(reqCost)) return false;
    var resCost = Number(resCfg.costBps);
    var ignoreEmptyDates = Boolean(opts && opts.ignoreEmptyDates);
    var cfgStart = String(cfg.startDate || '').trim();
    var cfgEnd = String(cfg.endDate || '').trim();
    var resStart = String(resCfg.effectiveStartDate || '').trim();
    var resEnd = String(resCfg.effectiveEndDate || '').trim();
    var startMatch = (ignoreEmptyDates && !cfgStart) ? true : (!cfgStart || cfgStart === resStart);
    var endMatch = (ignoreEmptyDates && !cfgEnd) ? true : (!cfgEnd || cfgEnd === resEnd);
    return String(cfg.strategy) === String(resCfg.strategy) &&
           String(cfg.profile || '').toLowerCase() === String(resCfg.profile || '').toLowerCase() &&
           String(cfg.portfolioSize) === String(resCfg.portfolioSize) &&
           String(cfg.rebalance) === String(resCfg.rebalance) &&
           String(cfg.benchmark) === String(resCfg.benchmark) &&
           Math.abs(resCost - reqCost) < 1e-6 &&
           startMatch &&
           endMatch;
  }

  function findMatchingPresetRun(cfg) {
    if (!btState.runsIndex || !btState.runsIndex.runs) return null;
    return btState.runsIndex.runs.find(function (run) {
      return configsMatch(cfg, run.config || {});
    }) || null;
  }

  function loadInitialBacktest(viewport, cfg) {
    btState.initialized = true;
    btState.execStatus = 'Validating Historical Data';
    btState.activeResult = null;
    btState.errorMessage = '';
    btState.infoMessage = '';
    renderPage(viewport, cfg);

    Promise.all([
      fetchJsonNoCache('./assets/backtests/runs_index.json').catch(function () { return null; }),
      fetchJsonNoCache('./assets/backtests/latest_backtest.json').catch(function () { return null; })
    ]).then(function (pair) {
      btState.runsIndex = pair[0];
      var latest = pair[1];
      if (latest && latest.status === 'COMPLETED' && latest.config) {
        btState.presetCache[latest.runId] = latest;
        if (!cfg.startDate) cfg.startDate = latest.config.effectiveStartDate || '';
        if (!cfg.endDate) cfg.endDate = latest.config.effectiveEndDate || '';
        if (configsMatch(cfg, latest.config)) {
          btState.activeResult = latest;
          btState.execStatus = 'Completed';
          btState.resultSource = isLocalEnvironment()
            ? 'Precomputed Python Default Snapshot (15 bps)'
            : 'Precomputed Python Preset (GitHub Pages)';
        } else {
          var match = findMatchingPresetRun(cfg);
          if (match && !isLocalEnvironment()) {
            loadPresetRun(viewport, cfg, match);
            return;
          }
          btState.activeResult = null;
          btState.execStatus = 'Configuration Pending';
        }
      } else {
        btState.activeResult = null;
        btState.execStatus = 'Configuration Pending';
      }
      renderPage(viewport, cfg);
    });
  }

  function loadPresetRun(viewport, cfg, presetMeta) {
    if (!presetMeta) return;
    if (btState.abortCtrl) {
      try { btState.abortCtrl.abort(); } catch (e) { /* ignore */ }
    }
    var runId = presetMeta.runId;
    if (btState.presetCache[runId] && configsMatch(cfg, btState.presetCache[runId].config)) {
      btState.activeResult = btState.presetCache[runId];
      btState.execStatus = 'Completed';
      btState.errorMessage = '';
      btState.infoMessage = '';
      btState.resultSource = 'Precomputed Python Preset (GitHub Pages)';
      renderPage(viewport, cfg);
      return;
    }

    var ctrl = typeof global.AbortController === 'function' ? new global.AbortController() : null;
    btState.abortCtrl = ctrl;
    btState.activeResult = null;
    btState.errorMessage = '';
    btState.infoMessage = '';
    btState.execStatus = 'Loading Preset';
    renderPage(viewport, cfg);

    fetchJsonNoCache('./assets/backtests/' + presetMeta.file, ctrl ? ctrl.signal : undefined)
      .then(function (res) {
        btState.abortCtrl = null;
        if (res && res.status === 'COMPLETED' && res.config && configsMatch(cfg, res.config)) {
          btState.presetCache[res.runId] = res;
          btState.activeResult = res;
          btState.execStatus = 'Completed';
          btState.resultSource = 'Precomputed Python Preset (GitHub Pages)';
          cfg.startDate = res.config.effectiveStartDate || cfg.startDate;
          cfg.endDate = res.config.effectiveEndDate || cfg.endDate;
        } else {
          btState.activeResult = null;
          btState.execStatus = 'Configuration Pending';
          btState.errorMessage = 'Loaded preset metadata did not match the selected configuration.';
        }
        renderPage(viewport, cfg);
      })
      .catch(function (err) {
        btState.abortCtrl = null;
        if (err && err.name === 'AbortError') return;
        btState.activeResult = null;
        btState.execStatus = 'Failed';
        btState.errorMessage = (err && err.message) ? err.message : 'Unable to load preset backtest JSON.';
        renderPage(viewport, cfg);
      });
  }

  function runBacktest(viewport, cfg) {
    if (btState.execStatus === 'Running Backtest' || btState.execStatus === 'Validating Historical Data' || btState.execStatus === 'Loading Preset') {
      return; // Prevent duplicate simultaneous executions
    }

    var parsedCost = parseCostBps(cfg.costBps);
    if (isNaN(parsedCost) || parsedCost < 0 || parsedCost > 100) {
      btState.activeResult = null;
      btState.execStatus = 'Failed';
      btState.infoMessage = '';
      btState.errorMessage = 'Transaction Cost & Slippage must be a valid number between 0 and 100 bps.';
      renderPage(viewport, cfg);
      return;
    }

    btState.errorMessage = '';
    btState.infoMessage = '';
    btState.resultSource = '';
    btState.activeResult = null; // Clear old metrics immediately while running or checking availability

    var payload = {
      strategy: cfg.strategy,
      profile: cfg.profile,
      portfolioSize: cfg.portfolioSize,
      rebalance: cfg.rebalance,
      benchmark: cfg.benchmark,
      costBps: parsedCost,
      startDate: cfg.startDate || null,
      endDate: cfg.endDate || null
    };

    if (!isLocalEnvironment()) {
      var match = findMatchingPresetRun(cfg);
      if (match) {
        loadPresetRun(viewport, cfg, match);
      } else {
        btState.execStatus = 'Configuration Pending';
        btState.infoMessage =
          'Configuration Pending: No precomputed GitHub Pages preset exists for ' +
          parsedCost + ' bps / date window ' + (cfg.startDate || 'auto') + ' to ' + (cfg.endDate || 'auto') +
          '. All 24 dropdown combinations are precomputed at 15 bps for the full historical range; run locally via start_dashboard.bat (scripts/serve_dashboard.py) for custom transaction costs or date ranges.';
        renderPage(viewport, cfg);
      }
      return;
    }

    var ctrl = typeof global.AbortController === 'function' ? new global.AbortController() : null;
    btState.abortCtrl = ctrl;
    btState.execStatus = 'Running Backtest';
    renderPage(viewport, cfg);

    global.fetch('./api/backtest/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (resp) {
      return resp.json().then(function (data) {
        if (!resp.ok && data && data.error) return data;
        return data;
      });
    }).then(function (res) {
      btState.abortCtrl = null;
      if (!res || res.status === 'FAILED' || res.status === 'INSUFFICIENT_HISTORICAL_DATA') {
        btState.activeResult = null;
        btState.execStatus = (res && res.status === 'INSUFFICIENT_HISTORICAL_DATA') ? 'Insufficient Historical Data' : 'Failed';
        btState.errorMessage = (res && res.error) ? res.error : 'Backtest execution failed.';
      } else if (res.status === 'COMPLETED' && res.config && configsMatch(payload, res.config, { ignoreEmptyDates: true })) {
        btState.execStatus = 'Completed';
        btState.errorMessage = '';
        btState.infoMessage = '';
        btState.activeResult = res;
        btState.resultSource = 'Live Local Python Engine (POST /api/backtest/run)';
        cfg.startDate = res.config.effectiveStartDate || cfg.startDate;
        cfg.endDate = res.config.effectiveEndDate || cfg.endDate;
      } else {
        btState.activeResult = null;
        btState.execStatus = 'Failed';
        btState.errorMessage = 'Returned backtest configuration did not match the submitted parameters.';
      }
      renderPage(viewport, cfg);
    }).catch(function (err) {
      btState.abortCtrl = null;
      btState.activeResult = null;
      if (err && err.name === 'AbortError') {
        btState.execStatus = 'Configuration Pending';
        btState.infoMessage = 'Backtest execution cancelled by user. Click Run Backtest to execute the selected configuration.';
      } else {
        btState.execStatus = 'Failed';
        btState.errorMessage = (err && err.message) ? err.message : 'Backtest request failed. Ensure scripts/serve_dashboard.py is running locally.';
      }
      renderPage(viewport, cfg);
    });
  }

  function renderEquityAndDrawdownCharts(eqContainer, ddContainer, curve, benchLabel) {
    if (!eqContainer || !ddContainer || !curve || curve.length < 2) return;
    var UI = NS.UI;

    var W = 780;
    var H_EQ = 230;
    var H_DD = 135;
    var padL = 52;
    var padR = 16;
    var padT = 16;
    var padB = 26;

    var portVals = curve.map(function (c) { return Number(c.portfolioIndex); });
    var benchVals = curve.map(function (c) { return c.benchmarkIndex != null ? Number(c.benchmarkIndex) : null; }).filter(function (v) { return v !== null; });
    var allY = portVals.concat(benchVals);
    var minY = Math.min.apply(null, allY);
    var maxY = Math.max.apply(null, allY);
    var yPad = Math.max(2, (maxY - minY) * 0.12);
    var yLo = minY - yPad;
    var yHi = maxY + yPad;

    function xFor(i) {
      return padL + (i / Math.max(1, curve.length - 1)) * (W - padL - padR);
    }
    function yEqFor(v) {
      return padT + (1 - (v - yLo) / Math.max(1e-6, yHi - yLo)) * (H_EQ - padT - padB);
    }

    var portPts = curve.map(function (c, i) { return xFor(i).toFixed(1) + ',' + yEqFor(c.portfolioIndex).toFixed(1); }).join(' ');
    var benchPts = curve.map(function (c, i) {
      return c.benchmarkIndex != null ? xFor(i).toFixed(1) + ',' + yEqFor(c.benchmarkIndex).toFixed(1) : null;
    }).filter(Boolean).join(' ');

    var areaPts = portPts + ' ' + xFor(curve.length - 1).toFixed(1) + ',' + (H_EQ - padB) + ' ' + xFor(0).toFixed(1) + ',' + (H_EQ - padB);

    var yTicks = [yLo, (yLo + yHi) / 2, yHi].map(function (val) {
      var yy = yEqFor(val);
      return '<line x1="' + padL + '" y1="' + yy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + yy.toFixed(1) + '" stroke="rgba(148,163,184,0.12)"/>' +
             '<text x="' + (padL - 8) + '" y="' + (yy + 3).toFixed(1) + '" text-anchor="end" fill="#6e809b" font-size="10" font-family="JetBrains Mono, monospace">' + val.toFixed(1) + '</text>';
    }).join('');

    var dateIdxs = [0, Math.floor((curve.length - 1) / 2), curve.length - 1];
    var xLabels = dateIdxs.map(function (idx) {
      var anc = idx === 0 ? 'start' : (idx === curve.length - 1 ? 'end' : 'middle');
      return '<text x="' + xFor(idx).toFixed(1) + '" y="' + (H_EQ - 6) + '" text-anchor="' + anc + '" fill="#6e809b" font-size="10" font-family="JetBrains Mono, monospace">' + UI.escapeHtml(curve[idx].date) + '</text>';
    }).join('');

    eqContainer.innerHTML =
      '<div class="mits-ms-bt-chart-wrap">' +
        '<svg viewBox="0 0 ' + W + ' ' + H_EQ + '" role="img" aria-label="Portfolio Equity Curve vs Benchmark">' +
          '<defs><linearGradient id="mitsBtEqGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#10b981" stop-opacity="0.24"/><stop offset="100%" stop-color="#10b981" stop-opacity="0.01"/></linearGradient></defs>' +
          yTicks + xLabels +
          '<polygon points="' + areaPts + '" fill="url(#mitsBtEqGrad)"/>' +
          (benchPts ? '<polyline fill="none" stroke="#60a5fa" stroke-width="1.8" stroke-dasharray="5 3" points="' + benchPts + '"/>' : '') +
          '<polyline fill="none" stroke="#10b981" stroke-width="2.2" points="' + portPts + '"/>' +
        '</svg>' +
        '<div class="mits-ms-bt-legend">' +
          '<span class="mits-ms-bt-legend-item"><span class="mits-ms-bt-swatch" style="background:#10b981;"></span>MITS V1.0 Portfolio (Normalized = 100.0)</span>' +
          '<span class="mits-ms-bt-legend-item"><span class="mits-ms-bt-swatch" style="background:#60a5fa;"></span>' + UI.escapeHtml(benchLabel) + '</span>' +
        '</div>' +
      '</div>';

    // Drawdown SVG
    var ddVals = curve.map(function (c) { return Number(c.drawdownPct || 0); });
    var minDd = Math.min(-1.0, Math.min.apply(null, ddVals));
    function yDdFor(v) {
      return 12 + (v / minDd) * (H_DD - 36);
    }
    var ddPts = curve.map(function (c, i) { return xFor(i).toFixed(1) + ',' + yDdFor(c.drawdownPct || 0).toFixed(1); }).join(' ');
    var ddArea = ddPts + ' ' + xFor(curve.length - 1).toFixed(1) + ',12 ' + xFor(0).toFixed(1) + ',12';
    var ddTicks = [0, minDd / 2, minDd].map(function (v) {
      var yy = yDdFor(v);
      return '<line x1="' + padL + '" y1="' + yy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + yy.toFixed(1) + '" stroke="rgba(148,163,184,0.12)"/>' +
             '<text x="' + (padL - 8) + '" y="' + (yy + 3).toFixed(1) + '" text-anchor="end" fill="#6e809b" font-size="10" font-family="JetBrains Mono, monospace">' + v.toFixed(1) + '%</text>';
    }).join('');
    var ddX = dateIdxs.map(function (idx) {
      var anc = idx === 0 ? 'start' : (idx === curve.length - 1 ? 'end' : 'middle');
      return '<text x="' + xFor(idx).toFixed(1) + '" y="' + (H_DD - 5) + '" text-anchor="' + anc + '" fill="#6e809b" font-size="10" font-family="JetBrains Mono, monospace">' + UI.escapeHtml(curve[idx].date) + '</text>';
    }).join('');

    ddContainer.innerHTML =
      '<div class="mits-ms-bt-chart-wrap">' +
        '<svg viewBox="0 0 ' + W + ' ' + H_DD + '" role="img" aria-label="Portfolio Underwater Drawdown Curve">' +
          ddTicks + ddX +
          '<polygon points="' + ddArea + '" fill="rgba(239,68,68,0.18)"/>' +
          '<polyline fill="none" stroke="#ef4444" stroke-width="1.8" points="' + ddPts + '"/>' +
        '</svg>' +
      '</div>';
  }

  function exportJson(res) {
    var blob = new Blob([JSON.stringify(res, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (res.runId || 'mits_backtest') + '.json';
    a.click();
  }

  function exportCsv(res) {
    var cols = ['signalDate', 'execDate', 'symbol', 'side', 'reason', 'shares', 'price', 'notional', 'txCost', 'netAmount', 'scoreAtSignal'];
    var lines = [cols.join(',')].concat((res.tradeLedger || []).map(function (t) {
      return cols.map(function (c) { return JSON.stringify(t[c] == null ? '' : t[c]); }).join(',');
    }));
    var blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (res.runId || 'mits_backtest') + '_trades.csv';
    a.click();
  }

  function renderDetailsTab(res) {
    var UI = NS.UI;
    var m = res.metrics || {};
    var dq = res.dataQuality || {};
    var es = res.executionStats || {};
    var rc = res.config || {};

    if (btState.activeTab === 'trades') {
      var ledger = res.tradeLedger || [];
      return (
        '<div style="display:flex;flex-direction:column;gap:12px;">' +
          '<div class="mits-ms-muted" style="font-size:12px;">Complete EOD trade ledger (' + ledger.length + ' orders across ' + (es.rebalanceCount || 0) + ' rebalances). Signals at EOD <code>t</code> execute strictly on next trading session <code>t+1</code>.</div>' +
          '<div class="mits-ms-bt-table-wrap" style="max-height:420px;overflow-y:auto;">' +
            '<table class="mits-ms-bt-table">' +
              '<thead><tr><th>Signal Date</th><th>Exec Date</th><th>Symbol</th><th>Side</th><th>Reason</th><th>Shares</th><th>Price</th><th>Notional</th><th>Tx Cost</th><th>Score</th></tr></thead>' +
              '<tbody>' +
                (ledger.length ? ledger.slice(0, 300).map(function (tr) {
                  return '<tr>' +
                    '<td class="mits-ms-num">' + UI.escapeHtml(tr.signalDate) + '</td>' +
                    '<td class="mits-ms-num">' + UI.escapeHtml(tr.execDate) + '</td>' +
                    '<td><strong>' + UI.escapeHtml(tr.symbol) + '</strong></td>' +
                    '<td><span class="mits-ms-badge ' + (tr.side === 'BUY' ? 'mits-ms-badge-elite' : 'mits-ms-badge-watch') + '">' + UI.escapeHtml(tr.side) + '</span></td>' +
                    '<td>' + UI.escapeHtml(tr.reason) + '</td>' +
                    '<td class="mits-ms-num">' + tr.shares + '</td>' +
                    '<td>' + fmtRupees(tr.price) + '</td>' +
                    '<td>' + fmtRupees(tr.notional) + '</td>' +
                    '<td>' + fmtRupees(tr.txCost) + '</td>' +
                    '<td class="mits-ms-num">' + (tr.scoreAtSignal != null ? Number(tr.scoreAtSignal).toFixed(1) : '—') + '</td>' +
                  '</tr>';
                }).join('') : '<tr><td colspan="10" class="mits-ms-muted">No trades executed in this window.</td></tr>') +
              '</tbody>' +
            '</table>' +
          '</div>' +
        '</div>'
      );
    }

    if (btState.activeTab === 'holdings') {
      var hold = res.currentHoldings || [];
      return (
        '<div style="display:flex;flex-direction:column;gap:12px;">' +
          '<div class="mits-ms-muted" style="font-size:12px;">Open portfolio holdings as of simulation end date <strong>' + UI.escapeHtml(rc.effectiveEndDate) + '</strong> (' + hold.length + ' active positions).</div>' +
          '<div class="mits-ms-bt-table-wrap">' +
            '<table class="mits-ms-bt-table">' +
              '<thead><tr><th>Symbol</th><th>Entry Date</th><th>Shares</th><th>Avg Cost</th><th>Latest Close</th><th>Market Value</th><th>Weight</th><th>Unrealized Return</th></tr></thead>' +
              '<tbody>' +
                (hold.length ? hold.map(function (h) {
                  return '<tr>' +
                    '<td><strong>' + UI.escapeHtml(h.symbol) + '</strong></td>' +
                    '<td class="mits-ms-num">' + UI.escapeHtml(h.entryDate || '—') + '</td>' +
                    '<td class="mits-ms-num">' + h.shares + '</td>' +
                    '<td>' + fmtRupees(h.avgCostPrice) + '</td>' +
                    '<td>' + fmtRupees(h.latestClosePrice) + '</td>' +
                    '<td>' + fmtRupees(h.marketValue) + '</td>' +
                    '<td>' + fmtNum(h.weightPct, 2, '%') + '</td>' +
                    '<td>' + fmtSigned(h.unrealizedReturnPct, 2, '%') + '</td>' +
                  '</tr>';
                }).join('') : '<tr><td colspan="8" class="mits-ms-muted">Portfolio is 100% in cash at end of simulation.</td></tr>') +
              '</tbody>' +
            '</table>' +
          '</div>' +
        '</div>'
      );
    }

    if (btState.activeTab === 'monthly') {
      var mos = m.monthlyReturns || [];
      var yrs = m.yearlyReturns || [];
      return (
        '<div class="mits-ms-bt-kv-grid">' +
          '<div class="mits-ms-bt-table-wrap">' +
            '<table class="mits-ms-bt-table" style="min-width:340px;">' +
              '<thead><tr><th>Month</th><th>Portfolio</th><th>Benchmark</th><th>End Value</th></tr></thead>' +
              '<tbody>' +
                mos.map(function (x) {
                  return '<tr><td class="mits-ms-num">' + UI.escapeHtml(x.month) + '</td><td>' + fmtSigned(x.portfolioReturnPct, 2, '%') + '</td><td>' + fmtSigned(x.benchmarkReturnPct, 2, '%') + '</td><td>' + fmtRupees(x.endingValue) + '</td></tr>';
                }).join('') +
              '</tbody>' +
            '</table>' +
          '</div>' +
          '<div class="mits-ms-bt-table-wrap">' +
            '<table class="mits-ms-bt-table" style="min-width:340px;">' +
              '<thead><tr><th>Year</th><th>Portfolio</th><th>Benchmark</th><th>End Value</th></tr></thead>' +
              '<tbody>' +
                yrs.map(function (x) {
                  return '<tr><td class="mits-ms-num">' + UI.escapeHtml(x.year) + '</td><td>' + fmtSigned(x.portfolioReturnPct, 2, '%') + '</td><td>' + fmtSigned(x.benchmarkReturnPct, 2, '%') + '</td><td>' + fmtRupees(x.endingValue) + '</td></tr>';
                }).join('') +
              '</tbody>' +
            '</table>' +
          '</div>' +
        '</div>'
      );
    }

    if (btState.activeTab === 'quality') {
      var bInfo = dq.benchmarkInfo || {};
      var caList = (es.excludedCorporateActions || []).slice(0, 12);
      return (
        '<div style="display:flex;flex-direction:column;gap:12px;">' +
          '<div class="mits-ms-bt-warn-box">' +
            (dq.warnings || []).map(function (w) { return '<div>&bull; ' + UI.escapeHtml(w) + '</div>'; }).join('') +
          '</div>' +
          '<div class="mits-ms-bt-kv-grid">' +
            '<div class="mits-ms-card" style="background:var(--mits-bg-surface-2);padding:12px 14px;font-size:12.5px;display:flex;flex-direction:column;gap:6px;">' +
              '<strong>Data Coverage &amp; Execution Guard</strong>' +
              '<div>Stored Historical Range: <span class="mits-ms-num">' + UI.escapeHtml(dq.availableStartDate) + ' &rarr; ' + UI.escapeHtml(dq.availableEndDate) + '</span> (' + dq.totalStoredSessions + ' sessions)</div>' +
              '<div>Effective Backtest Range: <span class="mits-ms-num">' + UI.escapeHtml(rc.effectiveStartDate) + ' &rarr; ' + UI.escapeHtml(rc.effectiveEndDate) + '</span> (' + m.tradingSessionsSimulated + ' sessions)</div>' +
              '<div>Earliest PIT Eligible Date (&ge;126d): <span class="mits-ms-num">' + UI.escapeHtml(dq.earliestPitEligibleDate) + '</span></div>' +
              '<div>Full 12M Horizon Unlock: <span class="mits-ms-num">' + UI.escapeHtml(dq.full12mLookbackDate || 'N/A') + '</span></div>' +
              '<div>Benchmark Resolved: <strong>' + UI.escapeHtml(bInfo.actualSymbolUsed || 'N/A') + '</strong> (' + UI.escapeHtml(bInfo.benchmarkStatus || 'UNKNOWN') + ')</div>' +
              '<div>Lookahead-Bias Verified: <span class="mits-ms-pos">Yes (Signal t &rarr; Exec t+1)</span></div>' +
            '</div>' +
            '<div class="mits-ms-card" style="background:var(--mits-bg-surface-2);padding:12px 14px;font-size:12.5px;display:flex;flex-direction:column;gap:6px;">' +
              '<strong>Corporate Actions &amp; Quote Safeguards</strong>' +
              '<div>OHLC Nulls / Duplicates / Zero Px: <span class="mits-ms-num">' + (dq.duplicateRows || 0) + ' dups &middot; ' + (dq.invalidZeroOrNegativePrices || 0) + ' invalid</span></div>' +
              '<div>Open &rarr; Close Fallbacks: <span class="mits-ms-num">' + (es.openFallbackToCloseCount || 0) + '</span></div>' +
              '<div>Quarantined Split Selections: <span class="mits-ms-num">' + (es.excludedCorporateActionsCount || 0) + '</span></div>' +
              '<div>Held-Position Discontinuities: <span class="mits-ms-num">' + (es.heldDiscontinuitiesCount || 0) + '</span></div>' +
              '<div>Suspended / Missing Quotes Carried: <span class="mits-ms-num">' + (es.suspendedEventsCount || 0) + '</span></div>' +
              (caList.length ? '<div class="mits-ms-muted" style="font-size:11px;">Sample Quarantined Split Signals: ' + caList.map(function (c) { return c.symbol + ' (' + c.anomalyDate + ' ' + c.ratio + 'x)'; }).join(', ') + '</div>' : '') +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    // Default tab: Performance vs Benchmark + Transaction Cost + Config Summary
    var best = m.bestPerformingStock;
    var worst = m.worstPerformingStock;
    function kv(l, v) {
      return '<div style="display:flex;justify-content:space-between;gap:10px;padding-bottom:6px;border-bottom:1px solid var(--mits-border-subtle);font-size:12.5px;"><span class="mits-ms-muted">' + UI.escapeHtml(l) + '</span><span>' + v + '</span></div>';
    }
    return (
      '<div class="mits-ms-bt-kv-grid">' +
        '<div style="display:flex;flex-direction:column;gap:7px;">' +
          '<div style="font-size:12.5px;font-weight:700;margin-bottom:2px;">Portfolio vs Benchmark Performance</div>' +
          kv('Portfolio Total Return', fmtSigned(m.totalReturnPct, 2, '%')) +
          kv('Benchmark Total Return', fmtSigned(m.benchmarkTotalReturnPct, 2, '%')) +
          kv('Portfolio CAGR / Bench CAGR', fmtSigned(m.cagrPct, 2, '%') + ' / ' + fmtSigned(m.benchmarkCagrPct, 2, '%')) +
          kv('Excess CAGR vs Benchmark', fmtSigned(m.excessCagrPct, 2, '%')) +
          kv('Annualized Volatility', fmtNum(m.annualizedVolatilityPct, 2, '%')) +
          kv('Calmar Ratio', fmtNum(m.calmarRatio, 2, '')) +
          kv('Average Drawdown / Max Recovery', fmtNum(m.averageDrawdownPct, 2, '%') + ' / <span class="mits-ms-num">' + (m.recoveryPeriodSessions || 0) + ' sessions</span>') +
          kv('Best Stock (Net Return)', best ? '<strong>' + UI.escapeHtml(best.symbol) + '</strong> ' + fmtSigned(best.returnPct, 2, '%') : 'N/A') +
          kv('Worst Stock (Net Return)', worst ? '<strong>' + UI.escapeHtml(worst.symbol) + '</strong> ' + fmtSigned(worst.returnPct, 2, '%') : 'N/A') +
        '</div>' +
        '<div style="display:flex;flex-direction:column;gap:7px;">' +
          '<div style="font-size:12.5px;font-weight:700;margin-bottom:2px;">Transaction Costs &amp; Backtest Configuration</div>' +
          kv('Strategy &amp; Profile', UI.escapeHtml(rc.strategy + ' (' + (rc.profile || '').toUpperCase() + ')')) +
          kv('Portfolio &amp; Rebalance', UI.escapeHtml(rc.portfolioSize + ' &middot; ' + rc.rebalance)) +
          kv('One-Way Cost / Benchmark', '<span class="mits-ms-num">' + rc.costBps + ' bps</span> &middot; ' + UI.escapeHtml((dq.benchmarkInfo && dq.benchmarkInfo.actualSymbolUsed) || rc.benchmark)) +
          kv('Effective Backtest Window', '<span class="mits-ms-num">' + UI.escapeHtml(rc.effectiveStartDate) + ' &rarr; ' + UI.escapeHtml(rc.effectiveEndDate) + ' (' + m.calendarDays + 'd)</span>') +
          kv('Number of Orders / Closed Trades', '<span class="mits-ms-num">' + m.numberOfTrades + ' / ' + m.totalClosedTrades + '</span>') +
          kv('One-Way Turnover', fmtNum(m.portfolioTurnoverOneWayPct, 2, '%')) +
          kv('Total Transaction Costs', fmtRupees(m.totalTransactionCostsRs)) +
          kv('Avg Holdings / Avg Cash Alloc', fmtNum(m.avgHoldings, 1, '') + ' / ' + fmtNum(m.avgCashAllocationPct, 2, '%')) +
          kv('Ending Capital (Start &#8377;1.00 Cr)', fmtRupees(m.endingPortfolioValueRs)) +
        '</div>' +
      '</div>'
    );
  }

  function renderPage(viewport, cfg) {
    if (!viewport) return;
    var UI = NS.UI;
    if (!btState.initialized) {
      loadInitialBacktest(viewport, cfg);
      return;
    }

    var localMode = isLocalEnvironment();
    var res = (btState.activeResult && btState.activeResult.config && configsMatch(cfg, btState.activeResult.config))
      ? btState.activeResult
      : null;
    if (btState.activeResult && !res) {
      // Defensive guard: never display an old result under a mismatched configuration
      btState.activeResult = null;
      if (btState.execStatus === 'Completed') {
        btState.execStatus = 'Configuration Pending';
      }
    }

    var m = res && res.metrics ? res.metrics : null;
    var dq = res && res.dataQuality ? res.dataQuality : {};
    var bInfo = dq.benchmarkInfo || {};
    var isRunning = btState.execStatus === 'Running Backtest' || btState.execStatus === 'Validating Historical Data' || btState.execStatus === 'Loading Preset';
    var isPending = btState.execStatus === 'Configuration Pending';

    var statusCls = btState.execStatus === 'Completed' ? 'mits-ms-badge-elite'
      : (btState.execStatus === 'Failed' || btState.execStatus === 'Insufficient Historical Data' ? 'mits-ms-badge-weak'
      : ((isRunning || isPending) ? 'mits-ms-badge-emerging' : 'mits-ms-badge-strong'));

    var benchLabel = (res && bInfo.actualSymbolUsed)
      ? (bInfo.actualSymbolUsed + (bInfo.isTri ? '' : ' (Price Index · Non-TRI Approximation)'))
      : cfg.benchmark;

    var minAvailDate = dq.earliestPitEligibleDate || '2026-05-07';
    var maxAvailDate = dq.availableEndDate || '';

    var warningHtml = '';
    if (btState.errorMessage) {
      warningHtml += '<div class="mits-ms-bt-err-box"><strong>' + UI.escapeHtml(btState.execStatus) + ':</strong> ' + UI.escapeHtml(btState.errorMessage) + '</div>';
    } else if (btState.infoMessage) {
      warningHtml += '<div class="mits-ms-bt-pending-box">' + UI.escapeHtml(btState.infoMessage) + '</div>';
    }
    if (res && dq.warnings && dq.warnings.length) {
      warningHtml +=
        '<div class="mits-ms-bt-warn-box">' +
          '<div><strong>METHODOLOGY &amp; DATA TRANSPARENCY DISCLOSURES:</strong> ' + UI.escapeHtml(dq.warnings.slice(0, 2).join(' | ')) + '</div>' +
        '</div>';
    }

    var modeLabel = localMode ? 'Local Dynamic Python Mode' : 'GitHub Pages Static Preset Mode';
    var activeCfgBarHtml = '';
    if (res && res.config) {
      var rc = res.config;
      activeCfgBarHtml =
        '<div class="mits-ms-bt-active-cfg" id="mits-ms-bt-active-cfg">' +
          '<strong>Result Linked To:</strong>' +
          '<span class="mits-ms-bt-cfg-pill">' + UI.escapeHtml(rc.profile.toUpperCase()) + '</span>' +
          '<span class="mits-ms-bt-cfg-pill">' + UI.escapeHtml(rc.portfolioSize) + '</span>' +
          '<span class="mits-ms-bt-cfg-pill">' + UI.escapeHtml(rc.rebalance) + '</span>' +
          '<span class="mits-ms-bt-cfg-pill">' + UI.escapeHtml((bInfo.actualSymbolUsed || rc.benchmark)) + '</span>' +
          '<span class="mits-ms-bt-cfg-pill mits-ms-num">' + UI.escapeHtml(rc.costBps) + ' bps</span>' +
          '<span class="mits-ms-bt-cfg-pill mits-ms-num">' + UI.escapeHtml(rc.effectiveStartDate + ' to ' + rc.effectiveEndDate) + '</span>' +
          (btState.resultSource ? '<span class="mits-ms-muted" style="margin-left:auto;font-size:11px;">Source: ' + UI.escapeHtml(btState.resultSource) + '</span>' : '') +
        '</div>';
    } else {
      activeCfgBarHtml =
        '<div class="mits-ms-bt-active-cfg" id="mits-ms-bt-active-cfg">' +
          '<strong>Selected Target:</strong>' +
          '<span class="mits-ms-bt-cfg-pill is-pending">' + UI.escapeHtml(String(cfg.profile || '').toUpperCase()) + '</span>' +
          '<span class="mits-ms-bt-cfg-pill is-pending">' + UI.escapeHtml(cfg.portfolioSize) + '</span>' +
          '<span class="mits-ms-bt-cfg-pill is-pending">' + UI.escapeHtml(cfg.rebalance) + '</span>' +
          '<span class="mits-ms-bt-cfg-pill is-pending">' + UI.escapeHtml(cfg.benchmark) + '</span>' +
          '<span class="mits-ms-bt-cfg-pill is-pending mits-ms-num">' + UI.escapeHtml(cfg.costBps === '' ? '?' : cfg.costBps) + ' bps</span>' +
          '<span class="mits-ms-muted" style="margin-left:auto;font-size:11px;">' + UI.escapeHtml(isRunning ? 'Executing selected configuration...' : 'Configuration Pending — no stale result shown') + '</span>' +
        '</div>';
    }

    var emptyMetricText = isRunning ? (btState.execStatus === 'Loading Preset' ? 'Loading...' : 'Running...') : (isPending ? 'Config Pending' : 'Unavailable');
    var emptySubText = isRunning
      ? 'Calculating in Python engine'
      : (localMode ? 'Click Run Backtest to compute' : 'Unavailable for custom params on static host');
    var emptyTone = isPending ? 'warn' : 'neutral';

    viewport.innerHTML =
      '<div class="mits-ms-page">' +
        '<div class="mits-ms-bt-status-bar">' +
          '<div><strong>MITS V1.0 Historical EOD Backtest Engine</strong> &middot; <span class="mits-ms-muted">' + UI.escapeHtml(modeLabel) + '</span></div>' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
            '<span class="mits-ms-badge ' + statusCls + '" id="mits-ms-bt-exec-badge">' + UI.escapeHtml(btState.execStatus) + '</span>' +
            (res ? '<span class="mits-ms-muted mits-ms-num" style="font-size:11px;">Run: ' + UI.escapeHtml(res.runId) + '</span>' : '') +
          '</div>' +
        '</div>' +

        warningHtml +

        '<div class="mits-ms-backtest-layout">' +
          '<div class="mits-ms-card">' +
            '<div class="mits-ms-card-header"><div class="mits-ms-card-title">Strategy &amp; Portfolio Construction</div></div>' +
            '<div class="mits-ms-card-body" style="display:flex;flex-direction:column;gap:12px;">' +
              '<div><label class="mits-ms-muted" style="font-size:11.5px;display:block;margin-bottom:4px;">Strategy Selection</label>' +
              '<select id="mits-ms-bt-strat" class="mits-ms-select" style="width:100%;">' +
                '<option value="MITS V1.0 Composite Momentum" selected>MITS V1.0 Composite Momentum</option>' +
              '</select></div>' +

              '<div><label class="mits-ms-muted" style="font-size:11.5px;display:block;margin-bottom:4px;">Profile Horizon</label>' +
              '<select id="mits-ms-bt-prof" class="mits-ms-select" style="width:100%;">' +
                '<option value="swing"' + (cfg.profile === 'swing' ? ' selected' : '') + '>Swing Profile (2–8 Weeks)</option>' +
                '<option value="positional"' + (cfg.profile === 'positional' ? ' selected' : '') + '>Positional Profile (3–12 Months)</option>' +
              '</select></div>' +

              '<div><label class="mits-ms-muted" style="font-size:11.5px;display:block;margin-bottom:4px;">Portfolio Construction</label>' +
              '<select id="mits-ms-bt-port" class="mits-ms-select" style="width:100%;">' +
                ['15 Equal-Weighted Stocks', '20 Equal-Weighted Stocks', '25 Volatility-Adjusted Stocks'].map(function (o) {
                  return '<option value="' + o + '"' + (cfg.portfolioSize === o ? ' selected' : '') + '>' + o + '</option>';
                }).join('') +
              '</select></div>' +

              '<div><label class="mits-ms-muted" style="font-size:11.5px;display:block;margin-bottom:4px;">Rebalancing Schedule</label>' +
              '<select id="mits-ms-bt-reb" class="mits-ms-select" style="width:100%;">' +
                ['Weekly (Friday EOD)', 'Monthly (Month-End EOD)'].map(function (o) {
                  return '<option value="' + o + '"' + (cfg.rebalance === o ? ' selected' : '') + '>' + o + '</option>';
                }).join('') +
              '</select></div>' +

              '<div><label class="mits-ms-muted" style="font-size:11.5px;display:block;margin-bottom:4px;">Benchmark Selection</label>' +
              '<select id="mits-ms-bt-bench" class="mits-ms-select" style="width:100%;">' +
                ['NIFTY 500 TRI', 'NIFTY 50 TRI'].map(function (o) {
                  return '<option value="' + o + '"' + (cfg.benchmark === o ? ' selected' : '') + '>' + o + '</option>';
                }).join('') +
              '</select></div>' +

              '<div><label class="mits-ms-muted" style="font-size:11.5px;display:block;margin-bottom:4px;">Transaction Cost &amp; Slippage (bps)</label>' +
              '<input type="number" id="mits-ms-bt-cost" class="mits-ms-input mits-ms-input-plain" value="' + UI.escapeHtml(cfg.costBps) + '" min="0" max="100"/></div>' +

              '<div class="mits-ms-bt-dates-grid">' +
                '<div><label class="mits-ms-muted" style="font-size:11.5px;display:block;margin-bottom:4px;">Historical Start Date</label>' +
                '<input type="date" id="mits-ms-bt-start" class="mits-ms-input mits-ms-input-plain" value="' + UI.escapeHtml(cfg.startDate || minAvailDate) + '" min="' + UI.escapeHtml(minAvailDate) + '" max="' + UI.escapeHtml(maxAvailDate) + '"/></div>' +
                '<div><label class="mits-ms-muted" style="font-size:11.5px;display:block;margin-bottom:4px;">Historical End Date</label>' +
                '<input type="date" id="mits-ms-bt-end" class="mits-ms-input mits-ms-input-plain" value="' + UI.escapeHtml(cfg.endDate || maxAvailDate) + '" min="' + UI.escapeHtml(minAvailDate) + '" max="' + UI.escapeHtml(maxAvailDate) + '"/></div>' +
              '</div>' +

              '<div class="mits-ms-bt-actions">' +
                '<div class="mits-ms-bt-action-row">' +
                  '<button type="button" class="mits-ms-btn mits-ms-btn-primary" id="mits-ms-bt-run"' + (isRunning ? ' disabled' : '') + '>' + (isRunning ? 'Running...' : 'Run Backtest') + '</button>' +
                  (isRunning ? '<button type="button" class="mits-ms-btn" id="mits-ms-bt-cancel">Cancel</button>' : '<button type="button" class="mits-ms-btn" id="mits-ms-bt-reset">Reset</button>') +
                '</div>' +
                (res ? '<div class="mits-ms-bt-action-row"><button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-bt-export-json">Export JSON</button><button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-bt-export-csv">Export Trades CSV</button></div>' : '') +
              '</div>' +
            '</div>' +
          '</div>' +

          '<div style="display:flex;flex-direction:column;gap:18px;min-width:0;">' +
            activeCfgBarHtml +

            '<div class="mits-ms-bt-kpi-4">' +
              kpiBox('CAGR', m ? fmtSigned(m.cagrPct, 2, '%') : emptyMetricText, m ? ('Bench: ' + (m.benchmarkCagrPct != null ? m.benchmarkCagrPct.toFixed(2) + '%' : 'N/A') + ' · ' + m.calendarDays + 'd') : emptySubText, m ? (m.cagrPct >= 0 ? 'pos' : 'neg') : emptyTone) +
              kpiBox('Maximum Drawdown', m ? fmtNum(m.maxDrawdownPct, 2, '%') : emptyMetricText, m ? ('Avg DD: ' + m.averageDrawdownPct + '% · Recov: ' + m.recoveryPeriodSessions + 'd') : emptySubText, m ? 'neg' : emptyTone) +
              kpiBox('Sharpe Ratio', m ? fmtNum(m.sharpeRatio, 2, '') : emptyMetricText, m ? ('Vol: ' + m.annualizedVolatilityPct + '% · Rf ' + m.riskFreeRateAnnualPct + '%') : emptySubText, m ? (m.sharpeRatio >= 1 ? 'pos' : 'neutral') : emptyTone) +
              kpiBox('Win Rate', m ? fmtNum(m.winRatePct, 2, '%') : emptyMetricText, m ? (m.winningClosedTrades + 'W / ' + m.losingClosedTrades + 'L (' + m.totalClosedTrades + ' closed)') : emptySubText, m ? (m.winRatePct >= 50 ? 'pos' : 'neutral') : emptyTone) +
            '</div>' +

            '<div class="mits-ms-card">' +
              '<div class="mits-ms-card-header"><div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Portfolio Equity Curve vs ' + UI.escapeHtml(benchLabel) + '</div><div class="mits-ms-card-subtitle">' + (res ? ('Normalized to 100.0 &middot; ' + UI.escapeHtml(res.config.effectiveStartDate) + ' to ' + UI.escapeHtml(res.config.effectiveEndDate)) : (isRunning ? 'Computing historical EOD equity curve...' : 'Configuration Pending')) + '</div></div></div>' +
              '<div class="mits-ms-card-body" id="mits-ms-bt-curve"></div>' +
            '</div>' +

            '<div class="mits-ms-card">' +
              '<div class="mits-ms-card-header"><div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Drawdown Analysis</div><div class="mits-ms-card-subtitle">Peak-to-trough portfolio decline (%) across simulation dates</div></div></div>' +
              '<div class="mits-ms-card-body" id="mits-ms-bt-dd-curve"></div>' +
            '</div>' +

            '<div class="mits-ms-card">' +
              '<div class="mits-ms-card-header"><div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Backtest Analytics &amp; Audit Ledger</div><div class="mits-ms-card-subtitle">Traceable metrics, closed/open holdings, calendar returns &amp; data safeguards</div></div></div>' +
              '<div class="mits-ms-card-body">' +
                '<div class="mits-ms-bt-tabs">' +
                  [
                    ['performance', 'Summary & Config'],
                    ['trades', 'Trade History (' + (res && res.tradeLedger ? res.tradeLedger.length : 0) + ')'],
                    ['holdings', 'Holdings (' + (res && res.currentHoldings ? res.currentHoldings.length : 0) + ')'],
                    ['monthly', 'Monthly & Yearly'],
                    ['quality', 'Data Quality & Limitations']
                  ].map(function (t) {
                    return '<button type="button" class="mits-ms-bt-tab ' + (btState.activeTab === t[0] ? 'is-active' : '') + '" data-bt-tab="' + t[0] + '">' + UI.escapeHtml(t[1]) + '</button>';
                  }).join('') +
                '</div>' +
                (res ? renderDetailsTab(res) : UI.emptyStateHtml(isRunning ? 'Backtest Calculation In Progress' : 'Configuration Pending', isRunning ? 'Executing the selected strategy configuration on historical NSE EOD data...' : (localMode ? 'Click Run Backtest to execute this configuration in the Local Python Backtest Engine.' : 'Select a supported 15 bps configuration or run locally via start_dashboard.bat for custom costs/dates.'))) +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    if (res && res.equityCurve && res.equityCurve.length >= 2) {
      renderEquityAndDrawdownCharts(viewport.querySelector('#mits-ms-bt-curve'), viewport.querySelector('#mits-ms-bt-dd-curve'), res.equityCurve, benchLabel);
    } else {
      var curveTitle = isRunning ? 'Generating Equity Curve...' : 'Configuration Pending';
      var curveMsg = isRunning ? 'Executing causal signal and portfolio simulation in Python.' : (localMode ? 'Click Run Backtest to compute equity and drawdown curves for this configuration.' : 'No precomputed chart is available for custom parameters on GitHub Pages.');
      viewport.querySelector('#mits-ms-bt-curve').innerHTML = UI.emptyStateHtml(curveTitle, curveMsg);
      viewport.querySelector('#mits-ms-bt-dd-curve').innerHTML = UI.emptyStateHtml(isRunning ? 'Generating Drawdown Curve...' : 'Configuration Pending', curveMsg);
    }

    function syncCfgInputs() {
      cfg.strategy = viewport.querySelector('#mits-ms-bt-strat').value;
      cfg.profile = viewport.querySelector('#mits-ms-bt-prof').value;
      cfg.portfolioSize = viewport.querySelector('#mits-ms-bt-port').value;
      cfg.rebalance = viewport.querySelector('#mits-ms-bt-reb').value;
      cfg.benchmark = viewport.querySelector('#mits-ms-bt-bench').value;
      cfg.costBps = viewport.querySelector('#mits-ms-bt-cost').value;
      cfg.startDate = viewport.querySelector('#mits-ms-bt-start').value;
      cfg.endDate = viewport.querySelector('#mits-ms-bt-end').value;
    }

    function handleConfigChange(restoreCostFocus) {
      if (btState.execStatus === 'Loading Preset' && btState.abortCtrl) {
        try { btState.abortCtrl.abort(); } catch (e) { /* ignore */ }
      }
      syncCfgInputs();
      if (btState.activeResult && btState.activeResult.config && configsMatch(cfg, btState.activeResult.config)) {
        return;
      }
      btState.activeResult = null;
      btState.errorMessage = '';
      btState.resultSource = '';

      if (!localMode) {
        var match = findMatchingPresetRun(cfg);
        if (match) {
          loadPresetRun(viewport, cfg, match);
          return;
        }
        btState.execStatus = 'Configuration Pending';
        btState.infoMessage =
          'Configuration Pending: No precomputed GitHub Pages preset matches Transaction Cost ' +
          (cfg.costBps === '' ? '(empty)' : cfg.costBps + ' bps') + ' / window ' +
          (cfg.startDate || 'auto') + ' to ' + (cfg.endDate || 'auto') +
          '. All 24 dropdown combinations are precomputed at 15 bps for the full historical range; run locally via start_dashboard.bat (scripts/serve_dashboard.py) for custom costs or dates.';
      } else {
        btState.execStatus = 'Configuration Pending';
        btState.infoMessage = 'Configuration updated to ' + String(cfg.profile).toUpperCase() + ' · ' + cfg.portfolioSize + ' · ' + cfg.rebalance + ' · ' + (cfg.costBps || '0') + ' bps. Click Run Backtest to execute in the Local Python Engine.';
      }
      renderPage(viewport, cfg);
      if (restoreCostFocus) {
        var cEl = viewport.querySelector('#mits-ms-bt-cost');
        if (cEl) {
          cEl.focus();
          try { cEl.setSelectionRange(cEl.value.length, cEl.value.length); } catch (e) { /* ignore number input restriction */ }
        }
      }
    }

    ['#mits-ms-bt-strat', '#mits-ms-bt-prof', '#mits-ms-bt-port', '#mits-ms-bt-reb', '#mits-ms-bt-bench', '#mits-ms-bt-start', '#mits-ms-bt-end'].forEach(function (sel) {
      var el = viewport.querySelector(sel);
      if (el) {
        el.addEventListener('change', function () { handleConfigChange(false); });
      }
    });

    var costEl = viewport.querySelector('#mits-ms-bt-cost');
    if (costEl) {
      costEl.addEventListener('input', function () { handleConfigChange(true); });
      costEl.addEventListener('change', function () {
        if (String(costEl.value).trim() === '') {
          costEl.value = '15';
        }
        handleConfigChange(false);
      });
    }

    var runBtn = viewport.querySelector('#mits-ms-bt-run');
    if (runBtn) {
      runBtn.addEventListener('click', function () {
        syncCfgInputs();
        if (String(cfg.costBps).trim() === '') cfg.costBps = '15';
        runBacktest(viewport, cfg);
      });
    }

    var cancelBtn = viewport.querySelector('#mits-ms-bt-cancel');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', function () {
        if (btState.abortCtrl) btState.abortCtrl.abort();
      });
    }

    var resetBtn = viewport.querySelector('#mits-ms-bt-reset');
    if (resetBtn) {
      resetBtn.addEventListener('click', function () {
        var defs = cloneDefaults();
        Object.keys(defs).forEach(function (k) { cfg[k] = defs[k]; });
        btState.errorMessage = '';
        btState.infoMessage = '';
        btState.activeResult = null;
        btState.resultSource = '';
        btState.initialized = false;
        renderPage(viewport, cfg);
      });
    }

    var expJson = viewport.querySelector('#mits-ms-bt-export-json');
    if (expJson && res) expJson.addEventListener('click', function () { exportJson(res); });
    var expCsv = viewport.querySelector('#mits-ms-bt-export-csv');
    if (expCsv && res) expCsv.addEventListener('click', function () { exportCsv(res); });

    viewport.querySelectorAll('.mits-ms-bt-tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        syncCfgInputs();
        btState.activeTab = btn.getAttribute('data-bt-tab');
        renderPage(viewport, cfg);
      });
    });
  }

  NS.BacktestLab = {
    renderPage: renderPage,
    _getState: function () { return btState; }
  };
})(window);
