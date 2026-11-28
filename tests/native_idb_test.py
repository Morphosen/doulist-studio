"""Run actual browser IndexedDB transactions on local test page; no remote traffic."""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from functools import partial
from threading import Thread
import os
ROOT=Path(__file__).resolve().parents[1]
server=ThreadingHTTPServer(('127.0.0.1',0),partial(SimpleHTTPRequestHandler,directory=str(ROOT)))
Thread(target=server.serve_forever,daemon=True).start()
try:
 with sync_playwright() as pw:
  b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM','/usr/bin/chromium'),headless=True,args=['--no-sandbox'])
  p=b.new_page();p.goto(f'http://127.0.0.1:{server.server_port}/tests/native-idb.html');expect(p.locator('#result')).to_contain_text('ALL NATIVE TESTS PASSED',timeout=15000);print(p.locator('#result').inner_text());b.close()
finally: server.shutdown()
