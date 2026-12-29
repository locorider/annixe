"""Read one PDF from standard input. Return page text or a fixed exit code."""

from contextlib import closing
import json
import math
from pathlib import Path
import resource
import signal
import subprocess
import sys
import time

LIMIT = 1024 * 1024
DEADLINE = time.monotonic() + 15
LOCAL_DATA = Path(sys.prefix) / "tessdata"
DATA_ARGS = ["--tessdata-dir", str(LOCAL_DATA)] if LOCAL_DATA.is_dir() else []


def cap(kind, limit):
    soft, hard = resource.getrlimit(kind)
    bound = min(n for n in (limit, soft, hard) if n != resource.RLIM_INFINITY)
    resource.setrlimit(kind, (bound, bound))


def limits():
    signal.alarm(16)
    cap(resource.RLIMIT_CPU, 12)
    cap(resource.RLIMIT_CORE, 0)
    cap(resource.RLIMIT_NOFILE, 64)
    cap(resource.RLIMIT_FSIZE, 0)
    if sys.platform.startswith("linux"):
        cap(resource.RLIMIT_AS, 768 * LIMIT)


def ocr_config():
    for root in ("/usr/bin", "/opt/homebrew/bin", "/usr/local/bin"):
        tool = Path(root) / "tesseract"
        if not tool.is_file():
            continue
        try:
            result = subprocess.run(
                [tool, "--list-langs", *DATA_ARGS], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL, timeout=2, check=True,
            )
            installed = result.stdout.decode().splitlines()
            langs = [lang for lang in ("eng", "deu", "fra", "ita") if lang in installed]
            if langs:
                return tool, langs
        except (OSError, UnicodeError, subprocess.SubprocessError):
            continue
    return None, []


def ocr(page, config):
    executable, langs = config
    if not executable:
        sys.exit(21)
    scale = 2.5
    width, height = (math.ceil(scale * value) for value in page.get_size())
    if min(width, height) <= 0 or max(width, height) > 12_000 or width * height > 8_000_000:
        sys.exit(22)
    with closing(page.render(scale=scale, grayscale=True, limit_image_cache=True,
                             may_draw_forms=False)) as bitmap:
        if bitmap.n_channels != 1 or bitmap.width != width or bitmap.height != height:
            sys.exit(22)
        # A PGM stream avoids temporary files and a second native image decoder.
        pixels = bytes(bitmap.buffer)
        stride = bitmap.stride
        pgm = f"P5\n{width} {height}\n255\n".encode() + b"".join(
            pixels[i:i+width] for i in range(0, stride * height, stride)
        )
    remaining = DEADLINE - time.monotonic()
    if remaining < 0.1:
        sys.exit(23)
    try:
        result = subprocess.run(
            [executable, "stdin", "stdout", *DATA_ARGS, "-l", "+".join(langs)], input=pgm,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=min(remaining, 8),
            check=True,
        )
    except subprocess.TimeoutExpired:
        sys.exit(23)
    except (OSError, subprocess.SubprocessError):
        sys.exit(24)
    return result.stdout.decode("utf-8")


def extract(pdfium):
    data = sys.stdin.buffer.read(LIMIT + 1)
    if len(data) > LIMIT or not data.startswith(b"%PDF-"):
        sys.exit(20)
    with pdfium.PdfDocument(data) as pdf:
        if pdfium.raw.FPDF_GetSecurityHandlerRevision(pdf) >= 0:
            sys.exit(20)
        if not 1 <= len(pdf) <= 100:
            sys.exit(22)
        pages, scanned, config = [], [], None
        budget = LIMIT
        for index in range(len(pdf)):
            with closing(pdf[index]) as page:
                with closing(page.get_textpage()) as layer:
                    if layer.count_chars() > budget:
                        sys.exit(22)
                    text = layer.get_text_bounded(errors="strict")
                if not any(c.isalnum() for c in text):
                    if config is None:
                        config = ocr_config()
                    text = ocr(page, config)
                    scanned.append(index + 1)
                if not any(c.isalnum() for c in text):
                    sys.exit(24)
                text = text.replace("\f", "\n").strip()
                budget -= len(text.encode("utf-8")) + bool(index)
                if budget < 0:
                    sys.exit(22)
                pages.append(text)
    return {"pages": pages, "ocr_pages": scanned}


def main():
    limits()
    import pypdfium2 as pdfium
    if str(pdfium.PYPDFIUM_INFO) != "5.16.1":
        sys.exit(25)
    if sys.argv[1:] == ["probe"]:
        result = {"ocr": ocr_config()[1]}
    else:
        result = extract(pdfium)
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode("utf-8"))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit(20)
