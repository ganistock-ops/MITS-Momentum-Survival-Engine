"""
MITS 360° - Momentum Survival Engine
Local HTTP Development Server (Serves Real NSE EOD JSONs from data/published/).
"""

import argparse
import http.server
import json
import socketserver
import sys
import threading
import webbrowser
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from backtesting.portfolio_engine import BacktestConfig
from backtesting.runner import execute_backtest, warm_pit_cache_parallel
from ingestion.historical_store import HistoricalStore
from ingestion.nse_universe import Nifty500Universe

_SERVER_CACHE_LOCK = threading.Lock()
_SERVER_PIT_CACHE = {}
_SERVER_PRELOADED = None


def _get_preloaded_data():
    global _SERVER_PRELOADED
    if _SERVER_PRELOADED is None:
        store = HistoricalStore()
        _SERVER_PRELOADED = (
            store.load_stocks(),
            store.load_indices(),
            Nifty500Universe().load_universe(),
        )
    return _SERVER_PRELOADED


class NoCacheDashboardHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT_DIR), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_POST(self):
        if self.path.split("?", 1)[0] == "/api/backtest/run":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length) if length > 0 else b"{}"
                body = json.loads(raw.decode("utf-8"))
                cfg = BacktestConfig(
                    strategy=str(body.get("strategy") or "MITS V1.0 Composite Momentum"),
                    profile=str(body.get("profile") or "swing"),
                    portfolio_size=str(body.get("portfolioSize") or "20 Equal-Weighted Stocks"),
                    rebalance=str(body.get("rebalance") or "Weekly (Friday EOD)"),
                    benchmark=str(body.get("benchmark") or "NIFTY 500 TRI"),
                    cost_bps=float(body.get("costBps") if body.get("costBps") is not None else 15.0),
                    start_date=body.get("startDate") or None,
                    end_date=body.get("endDate") or None,
                )
                with _SERVER_CACHE_LOCK:
                    preloaded = _get_preloaded_data()
                    warm_pit_cache_parallel([cfg], _SERVER_PIT_CACHE, preloaded)
                    result = execute_backtest(
                        cfg,
                        save_artifact=False,
                        pit_cache=_SERVER_PIT_CACHE,
                        preloaded_data=preloaded,
                    )
                out = json.dumps(result).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(out)))
                self.end_headers()
                self.wfile.write(out)
            except Exception as exc:
                err = json.dumps({"status": "FAILED", "error": str(exc)}).encode("utf-8")
                self.send_response(400)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(err)))
                self.end_headers()
                self.wfile.write(err)
            return
        self.send_error(404, "Unsupported POST endpoint")


class ReusableTCPServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def serve(port: int = 8080, open_browser: bool = True) -> None:
    bound_port = port
    httpd = None
    for candidate in [port, port + 1, port + 2, 0]:
        try:
            httpd = ReusableTCPServer(("127.0.0.1", candidate), NoCacheDashboardHandler)
            bound_port = httpd.server_address[1]
            break
        except OSError:
            continue

    if httpd is None:
        raise RuntimeError("Could not bind a local HTTP port for MITS 360° Dashboard.")

    local_url = f"http://127.0.0.1:{bound_port}/index.html"
    wp_local_url = f"http://127.0.0.1:{bound_port}/wordpress/mits-momentum-survival.html?eod_base=../data/published"

    print("=" * 72)
    print("MITS 360° – MOMENTUM SURVIVAL ENGINE (LOCAL NSE EOD DASHBOARD)")
    print(f"Local Dashboard URL : {local_url}")
    print(f"WordPress Local Test: {wp_local_url}")
    print("Data Source         : ./data/published/ (Real NSE EOD JSONs)")
    print("Press Ctrl+C to stop the local server.")
    print("=" * 72)

    if open_browser:
        webbrowser.open(local_url)

    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down MITS 360° local dashboard server.")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Serve MITS 360° Local NSE EOD Dashboard")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    serve(port=args.port, open_browser=not args.no_browser)
    sys.exit(0)
