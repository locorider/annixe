"""Check exactly the files that go to GitHub Pages under its project prefix."""

from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile
import threading

FILES = {"index.html", "demo.js", "site.css", "elevation.svg", "window.svg", "mark.svg"}
ROOT = Path(__file__).resolve().parents[1]
publish_pages = runpy.run_path(str(ROOT / "scripts" / "swiss.py"))["publish_pages"]


def build(destination):
    destination.mkdir()
    for name in sorted(FILES):
        source = ROOT / "site" / name
        if not source.is_file() or source.is_symlink():
            raise ValueError(name)
        shutil.copyfile(source, destination / name)
    publish_pages(destination, os.environ.get("GITHUB_REPOSITORY", ""))


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        build(Path(tmp) / "annixe")
        handler = partial(SimpleHTTPRequestHandler, directory=tmp)
        with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                url = f"http://127.0.0.1:{server.server_port}/annixe/"
                subprocess.run(["node", "tests/site.cjs"], check=True,
                               env=dict(os.environ, SITE_URL=url, SITE_AXE="1"))
            finally:
                server.shutdown()
                thread.join()
        if os.environ.get("GITHUB_ACTIONS") == "true":
            shutil.copytree(Path(tmp) / "annixe", Path("_site"))
