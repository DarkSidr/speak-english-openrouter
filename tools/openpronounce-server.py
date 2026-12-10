#!/usr/bin/env python3
"""A tiny local HTTP service for OpenPronounce.

The Speak English plugin talks to this service instead of OpenRouter when
"Local pronunciation assessment" is enabled. It loads the Wav2Vec2 models once
and keeps them in memory, so a check takes well under a second on CPU after the
first request.

    POST /assess
    {"audio_base64": "...", "text": "I'll tell him about it.", "language": "en"}

    {"mode": "read", "score": 81.5, "scores": {...}, "reliable": true,
     "transcription": "...", "errors": [...]}

    GET /health
    {"ok": true, "service": "openpronounce", "version": "1.1.0"}

Run it with the virtual environment that has openpronounce installed:

    ~/.local/share/openpronounce/venv/bin/python tools/openpronounce-server.py
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import shutil
import signal
import sys
import tempfile
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
from openpronounce import LANGUAGES, __version__, assess, load_audio

MAX_BODY_BYTES = 20 * 1024 * 1024
MAX_AUDIO_SECONDS = 180
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8765

# The models are not thread-safe enough to score several takes at once, and the
# service is used by one learner on one machine.
MODEL_LOCK = threading.Lock()


def number(value, digits=1):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return round(number, digits)


def scores_of(result):
    scores = result.get("scores") or {}
    if not isinstance(scores, dict):
        return {}
    return {key: number(value) for key, value in scores.items() if number(value) is not None}


def phones_of(item):
    phones = []
    for phone in item.get("phones") or []:
        if not isinstance(phone, dict):
            continue
        phones.append({
            "expected": str(phone.get("expected") or ""),
            "heard": str(phone.get("heard") or ""),
            "confidence": number(phone.get("confidence"), 3),
        })
    return phones


def errors_of(differences):
    errors = []
    for item in differences.get("errors") or []:
        if not isinstance(item, dict):
            continue
        word = str(item.get("word") or "")
        if word == "":
            continue
        actual = str(item.get("actual") or "")
        errors.append({
            "word": word,
            "expected": str(item.get("expected") or ""),
            "heard": actual,
            "missing": bool(item.get("missing")) or actual == "",
            "confidence": number(item.get("confidence"), 3),
            "phones": phones_of(item),
        })
    return errors


def compact(result):
    if result.get("mode") == "free":
        words = []
        for item in result.get("words") or []:
            if not isinstance(item, dict):
                continue
            words.append({
                "word": str(item.get("word") or ""),
                "start": number(item.get("start"), 2),
                "end": number(item.get("end"), 2),
                "unclear": bool(item.get("unclear")),
                "confidence": number(item.get("confidence"), 3),
            })
        return {
            "mode": "free",
            "score": number(result.get("score")),
            "scores": scores_of(result),
            "reliable": bool(result.get("reliable")),
            "reasons": [str(reason) for reason in result.get("reasons") or []],
            "transcription": str(result.get("transcribe") or ""),
            "duration": number(result.get("duration"), 2),
            "speechDuration": number(result.get("speech_duration"), 2),
            "unclearWords": [str(word) for word in result.get("unclear_words") or []],
            "words": words,
        }

    differences = result.get("differences") or {}
    errors = errors_of(differences)
    words = []
    for item in differences.get("words") or []:
        if not isinstance(item, dict):
            continue
        word = str(item.get("word") or "")
        if word == "":
            continue
        expected = "".join(str(phone) for phone in item.get("expected") or [])
        heard = "".join(str(phone) for phone in item.get("actual") or [])
        words.append({
            "word": word,
            "expected": expected,
            "heard": heard,
            "mispronounced": bool(item.get("mispronounced")) or bool(item.get("missing")),
            "missing": bool(item.get("missing")),
            "confidence": number(item.get("confidence"), 3),
        })
    return {
        "mode": "read",
        "score": number(result.get("score")),
        "scores": scores_of(result),
        "reliable": bool(result.get("reliable")),
        "reasons": [str(reason) for reason in result.get("reasons") or []],
        "transcription": str(result.get("transcribe") or ""),
        "audioQuality": result.get("audio_quality") if isinstance(result.get("audio_quality"), dict) else None,
        "wordErrorRate": number(differences.get("word_error_rate"), 3),
        "phonemeErrorRate": number(differences.get("phoneme_error_rate"), 3),
        "flagged": len(errors),
        "words": words,
        "errors": errors,
    }


def language_code(value):
    code = str(value or "en").lower().split("-")[0].split("_")[0]
    if code not in LANGUAGES:
        raise ValueError(f"language {value!r} is not supported by OpenPronounce")
    return code


def assess_request(payload):
    try:
        audio_base64 = payload["audio_base64"]
    except KeyError as error:
        raise ValueError("audio_base64 is required") from error
    if not isinstance(audio_base64, str) or audio_base64 == "":
        raise ValueError("audio_base64 is empty")
    try:
        audio = base64.b64decode(audio_base64.encode("ascii"), validate=True)
    except Exception as error:
        raise ValueError("audio_base64 is not valid base64") from error
    if len(audio) < 44:
        raise ValueError("the recording is empty or not a WAV file")
    text = str(payload.get("text") or "").strip()
    if len(text) > 4000:
        raise ValueError("the text is longer than 4000 characters")
    lang = language_code(payload.get("language"))
    if lang != "en" and shutil.which("espeak-ng") is None:
        raise ValueError("espeak-ng is required for languages other than English")

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as handle:
        handle.write(audio)
        path = handle.name
    try:
        waveform = load_audio(path)
        seconds = len(waveform) / 16000
        if seconds > MAX_AUDIO_SECONDS:
            raise ValueError(f"the recording is longer than {MAX_AUDIO_SECONDS} seconds")
        with MODEL_LOCK:
            if text:
                # No reference TTS and no pitch contours: the trained scorer and
                # the phone recogniser do not need them, and the service stays
                # offline and fast.
                result = assess(waveform, text, lang=lang, acoustic=False, prosody=False)
            else:
                result = assess(waveform, lang=lang)
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass
    return compact(result)


def warm_up():
    """Load both Wav2Vec2 models before the first learner waits for them."""
    try:
        silence = np.zeros(16000, dtype=np.float32)
        with MODEL_LOCK:
            assess(silence, "hello", lang="en", acoustic=False, prosody=False)
        print("openpronounce: models loaded", file=sys.stderr, flush=True)
    except Exception:
        traceback.print_exc()


class Handler(BaseHTTPRequestHandler):
    server_version = "OpenPronounceService/" + __version__

    def log_message(self, fmt, *args):
        print("openpronounce: " + (fmt % args), file=sys.stderr, flush=True)

    def send_json(self, status, body):
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path.split("?")[0] == "/health":
            self.send_json(200, {
                "ok": True,
                "service": "openpronounce",
                "version": __version__,
                "languages": sorted(LANGUAGES),
            })
            return
        self.send_json(404, {"error": {"message": "not found"}})

    def do_POST(self):
        if self.path.split("?")[0] != "/assess":
            self.send_json(404, {"error": {"message": "not found"}})
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > MAX_BODY_BYTES:
                raise ValueError("the request body is empty or too large")
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict):
                raise ValueError("the request must be a JSON object")
            self.send_json(200, assess_request(payload))
        except ValueError as error:
            self.send_json(400, {"error": {"message": str(error)}})
        except Exception:
            traceback.print_exc()
            self.send_json(500, {"error": {"message": "the local pronunciation service failed"}})


def main():
    parser = argparse.ArgumentParser(description="Local OpenPronounce service for the Speak English plugin")
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--no-warm-up", action="store_true")
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"openpronounce: listening on http://{args.host}:{args.port}", file=sys.stderr, flush=True)
    if not args.no_warm_up:
        threading.Thread(target=warm_up, daemon=True).start()

    def stop(_signum, _frame):
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    server.serve_forever()
    server.server_close()


if __name__ == "__main__":
    main()
