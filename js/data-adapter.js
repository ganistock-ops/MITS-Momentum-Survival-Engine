/**
 * MITS 360° - Momentum Survival Engine
 * Production Data Adapter Layer (NSE EOD JSON + Manifest Cache Invalidation)
 *
 * Guarantees:
 * - Validates manifest.json first and uses manifest.cacheBustToken for cache busting.
 * - Connects strictly to configured production EOD JSON endpoints.
 * - Zero silent fallback to demo or sample fixtures.
 */
(function (global) {
  'use strict';

  var NS = (global.MITS_MS = global.MITS_MS || {});
  var STORAGE_KEY_URL = 'mits_ms_prod_base_url';

  function getConfig() {
    return global.MITS_DATA_SOURCE_CONFIG || {
      mode: 'production',
      productionBaseUrl: '',
      endpoints: {
        manifest: 'manifest.json',
        marketOverview: 'market_overview.json',
        momentumLeaders: 'momentum_leaders.json',
        swingRankings: 'swing_rankings.json',
        positionalRankings: 'positional_rankings.json',
        momentumRising: 'momentum_rising.json',
        momentumSurvival: 'momentum_survival.json',
        sectorMomentum: 'sector_momentum.json',
        momentumWeakening: 'momentum_weakening.json',
        squeezeMomentum: 'squeeze_momentum.json',
        stockDetailsDir: 'stock_details'
      },
      staleThresholdDays: 5,
      requestTimeoutMs: 10000
    };
  }

  function getInitialEndpoint() {
    try {
      var params = new URLSearchParams(global.location.search || '');
      var qp = params.get('eod_base');
      if (qp) return qp.trim();
      if (global.localStorage) {
        var saved = global.localStorage.getItem(STORAGE_KEY_URL);
        if (saved) return saved.trim();
      }
    } catch (e) { /* ignore storage restrictions */ }
    return (getConfig().productionBaseUrl || '').trim();
  }

  var runtimeState = {
    mode: 'production',
    customEndpoint: getInitialEndpoint(),
    simulatedFault: 'none',
    activeCacheToken: ''
  };

  function joinUrl(base, path, cacheToken) {
    var cleanBase = String(base || '').replace(/\/+$/, '');
    var cleanPath = String(path || '').replace(/^\/+/, '');
    var url = cleanBase ? cleanBase + '/' + cleanPath : cleanPath;
    if (cacheToken) {
      url += (url.indexOf('?') === -1 ? '?' : '&') + 'v=' + encodeURIComponent(cacheToken);
    }
    return url;
  }

  function fetchWithTimeout(url, timeoutMs) {
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = null;
    if (controller) {
      timer = setTimeout(function () { controller.abort(); }, timeoutMs || 10000);
    }
    return fetch(url, {
      cache: 'no-store',
      signal: controller ? controller.signal : undefined
    }).finally(function () {
      if (timer) clearTimeout(timer);
    });
  }

  function isDateStale(eodDateStr, thresholdDays) {
    if (!eodDateStr) return false;
    var parsed = new Date(eodDateStr + 'T18:00:00Z');
    if (isNaN(parsed.getTime())) return false;
    var diffDays = (Date.now() - parsed.getTime()) / (1000 * 60 * 60 * 24);
    return diffDays > (thresholdDays || 5);
  }

  function loadJsonResource(filename, options) {
    options = options || {};
    var cfg = getConfig();
    var stockSymbol = options.stockSymbol || null;

    if (runtimeState.simulatedFault === 'network_error') {
      return Promise.resolve({
        ok: false,
        errorType: 'NETWORK_ERROR',
        message: 'Latest EOD data unavailable. Simulated network timeout / unreachable JSON endpoint.'
      });
    }
    if (runtimeState.simulatedFault === 'missing_json') {
      return Promise.resolve({
        ok: false,
        errorType: 'MISSING_FILE',
        message: 'Latest EOD data unavailable. Requested JSON artifact (' + filename + ') returned HTTP 404.'
      });
    }
    if (runtimeState.simulatedFault === 'invalid_json') {
      return Promise.resolve({
        ok: false,
        errorType: 'INVALID_JSON',
        message: 'Latest EOD data unavailable. Malformed JSON schema received from endpoint.'
      });
    }
    if (runtimeState.simulatedFault === 'missing_stock' && stockSymbol) {
      return Promise.resolve({
        ok: false,
        errorType: 'MISSING_STOCK_RECORD',
        message: 'Stock record "' + stockSymbol + '" was not found in published EOD stock_details.'
      });
    }

    var prodBase = (runtimeState.customEndpoint || cfg.productionBaseUrl || '').trim();
    if (!prodBase) {
      return Promise.resolve({
        ok: false,
        errorType: 'UNCONFIGURED_ENDPOINT',
        message: 'Latest EOD data unavailable. Configure your GitHub Pages / HTTPS published JSON endpoint in Settings.'
      });
    }

    if (global.location && global.location.protocol === 'file:' && prodBase.indexOf('http') !== 0) {
      return Promise.resolve({
        ok: false,
        errorType: 'FILE_PROTOCOL_BLOCKED',
        message: 'Latest EOD data unavailable over file:// due to browser CORS restrictions. Launch start_dashboard.bat (or run: python scripts/serve_dashboard.py) and open http://127.0.0.1:8080/index.html.'
      });
    }

    var token = options.bustNow ? String(Date.now()) : (runtimeState.activeCacheToken || '');
    var prodUrl = joinUrl(prodBase, filename, token);
    return fetchWithTimeout(prodUrl, cfg.requestTimeoutMs)
      .then(function (resp) {
        if (!resp.ok) {
          throw new Error('HTTP ' + resp.status + ' while fetching ' + filename);
        }
        return resp.text();
      })
      .then(function (raw) {
        var parsed;
        try {
          parsed = JSON.parse(raw);
        } catch (e) {
          return {
            ok: false,
            errorType: 'INVALID_JSON',
            message: 'Latest EOD data unavailable. Invalid JSON received from ' + prodUrl
          };
        }
        if (!parsed || typeof parsed !== 'object' || !parsed.meta || parsed.meta.isDemoData === true) {
          return {
            ok: false,
            errorType: 'SCHEMA_ERROR',
            message: 'Latest EOD data unavailable. Payload rejected (missing metadata or non-production fixture).'
          };
        }
        var stale = runtimeState.simulatedFault === 'stale_eod' || isDateStale(parsed.meta.eodDate, cfg.staleThresholdDays);
        if (runtimeState.simulatedFault === 'stale_eod') {
          parsed.meta.dataStatus = 'STALE_EOD';
        }
        return {
          ok: true,
          isDemo: false,
          isStale: stale,
          data: parsed
        };
      })
      .catch(function (err) {
        return {
          ok: false,
          errorType: 'FETCH_FAILED',
          message: 'Latest EOD data unavailable. (' + (err && err.message ? err.message : 'Unable to reach EOD JSON endpoint') + ')'
        };
      });
  }

  function loadLazyEodFeed(file, moduleLabel, expectedEodDate) {
    var ep = getConfig().endpoints;
    var ensureToken = runtimeState.activeCacheToken
      ? Promise.resolve({ ok: true })
      : loadJsonResource(ep.manifest || 'manifest.json', { bustNow: true }).then(function (manRes) {
          if (!manRes.ok) return manRes;
          var manifest = manRes.data;
          if (manifest.publicationStatus !== 'PUBLISHED' || !manifest.eodDate) {
            return { ok: false, errorType: 'INVALID_MANIFEST', message: 'Latest EOD data unavailable. Publication manifest is incomplete.' };
          }
          runtimeState.activeCacheToken = manifest.cacheBustToken || manifest.eodDate || String(Date.now());
          return { ok: true, manifestDate: manifest.eodDate };
        });

    return ensureToken.then(function (tokRes) {
      if (!tokRes.ok) return tokRes;
      return loadJsonResource(file).then(function (res) {
        if (!res.ok) return res;
        var targetDate = expectedEodDate || tokRes.manifestDate || '';
        if (targetDate && res.data.meta && res.data.meta.eodDate !== targetDate) {
          return {
            ok: false,
            errorType: 'EOD_MISMATCH',
            message: 'Latest EOD data unavailable. ' + moduleLabel + ' date (' + res.data.meta.eodDate + ') mismatches manifest (' + targetDate + ').'
          };
        }
        return res;
      });
    });
  }

  NS.DataAdapter = {
    getState: function () {
      return Object.assign({}, runtimeState);
    },
    setCustomEndpoint: function (url) {
      var clean = String(url || '').trim();
      runtimeState.customEndpoint = clean;
      try {
        if (global.localStorage) {
          if (clean) global.localStorage.setItem(STORAGE_KEY_URL, clean);
          else global.localStorage.removeItem(STORAGE_KEY_URL);
        }
      } catch (e) { /* ignore */ }
    },
    setSimulatedFault: function (fault) {
      runtimeState.simulatedFault = fault || 'none';
    },
    loadAllDashboardData: function () {
      var ep = getConfig().endpoints;
      var manifestFile = ep.manifest || 'manifest.json';

      return loadJsonResource(manifestFile, { bustNow: true }).then(function (manRes) {
        if (!manRes.ok) {
          return {
            ok: false,
            errorType: manRes.errorType,
            message: manRes.message
          };
        }
        var manifest = manRes.data;
        if (manifest.publicationStatus !== 'PUBLISHED' || !manifest.eodDate) {
          return {
            ok: false,
            errorType: 'INVALID_MANIFEST',
            message: 'Latest EOD data unavailable. Publication manifest is incomplete or unpublished.'
          };
        }
        runtimeState.activeCacheToken = manifest.cacheBustToken || manifest.eodDate || String(Date.now());

        return Promise.all([
          loadJsonResource(ep.marketOverview),
          loadJsonResource(ep.swingRankings),
          loadJsonResource(ep.positionalRankings),
          loadJsonResource(ep.momentumRising),
          loadJsonResource(ep.momentumSurvival),
          loadJsonResource(ep.sectorMomentum),
          loadJsonResource(ep.momentumWeakening)
        ]).then(function (results) {
          var firstError = results.find(function (r) { return !r.ok; });
          if (firstError) {
            return {
              ok: false,
              errorType: firstError.errorType,
              message: firstError.message
            };
          }
          var overview = results[0].data;
          if (overview.meta && overview.meta.eodDate !== manifest.eodDate) {
            return {
              ok: false,
              errorType: 'EOD_MISMATCH',
              message: 'Latest EOD data unavailable. Manifest date (' + manifest.eodDate + ') mismatches overview (' + overview.meta.eodDate + ').'
            };
          }
          return {
            ok: true,
            isDemo: false,
            isStale: Boolean(manRes.isStale) || results.some(function (r) { return r.isStale; }),
            payload: {
              manifest: manifest,
              overview: overview,
              swingRankings: results[1].data,
              positionalRankings: results[2].data,
              rising: results[3].data,
              survival: results[4].data,
              sectors: results[5].data,
              weakening: results[6].data
            }
          };
        });
      });
    },
    loadSqueezeMomentumData: function (expectedEodDate) {
      var ep = getConfig().endpoints;
      return loadLazyEodFeed(ep.squeezeMomentum || 'squeeze_momentum.json', 'Squeeze Momentum', expectedEodDate);
    },
    loadDarvasBoxData: function (expectedEodDate) {
      var ep = getConfig().endpoints;
      return loadLazyEodFeed(ep.darvasBox || 'darvas_box.json', 'Darvas Box', expectedEodDate);
    },
    loadVcpMomentumData: function (expectedEodDate) {
      var ep = getConfig().endpoints;
      return loadLazyEodFeed(ep.vcpMomentum || 'vcp_momentum.json', 'VCP Momentum', expectedEodDate);
    },
    loadStockDetail: function (symbol) {
      var ep = getConfig().endpoints;
      var cleanSym = String(symbol || '').trim().toUpperCase();
      var path = joinUrl(ep.stockDetailsDir, cleanSym + '.json');
      return loadJsonResource(path, { stockSymbol: cleanSym });
    }
  };
})(window);
