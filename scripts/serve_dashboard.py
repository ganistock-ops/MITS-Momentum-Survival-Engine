"""
MITS 360° - Momentum Survival Engine
Local HTTP Development Server (Serves Real NSE EOD JSONs from data/published/).
"""

import argparse
import http.server
import socketserver
import sys
import webbrowser
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent


class NoCacheDashboardHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT_DIR), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()


class ReusableTCPServer(socketserver.TCPServer):
    allow_reuse_address = True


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
