# app.py
import os
import time
import threading
import requests
from flask import Flask, request, jsonify, send_from_directory

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

def load_env_file():
    env = {}
    env_path = os.path.join(BASE_DIR, ".env")
    if os.path.exists(env_path):
        try:
            with open(env_path, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line or line.startswith("#") or "=" not in line:
                        continue
                    k, v = line.split("=", 1)
                    env[k.strip()] = v.strip().strip('"').strip("'")
        except Exception:
            pass
    return env

ENV_DATA = load_env_file()

NVIDIA_API_KEY = (
    ENV_DATA.get("NVIDIA_API_KEY")
    or os.environ.get("NVIDIA_API_KEY")
    or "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"
)
PRIMARY_MODEL = (
    ENV_DATA.get("PRIMARY_MODEL")
    or os.environ.get("PRIMARY_MODEL")
    or "nvidia/nemotron-3.5-lightning-30b-a3b"
)
NVIDIA_ENDPOINT = "https://integrate.api.nvidia.com/v1/chat/completions"

app = Flask(__name__, static_folder=None)

@app.after_request
def add_cors_headers(response):
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    return response

@app.route("/")
def serve_index():
    return send_from_directory(BASE_DIR, "index.html")

@app.route("/index.html")
def serve_index_direct():
    return send_from_directory(BASE_DIR, "index.html")

@app.route("/ping", methods=["GET"])
def ping():
    return jsonify({
        "ok": True,
        "status": "alive",
        "model": PRIMARY_MODEL,
        "time": time.strftime("%Y-%m-%d %H:%M:%S")
    })

@app.route("/api/chat", methods=["POST", "OPTIONS"])
def api_chat():
    if request.method == "OPTIONS":
        return ("", 204)

    data = request.get_json(silent=True) or {}
    messages = data.get("messages") or []
    model = data.get("model") or PRIMARY_MODEL

    if not messages:
        return jsonify({"ok": False, "error": "Mesaj listesi boş."}), 400

    payload = {
        "model": model,
        "messages": messages,
        "temperature": 0.6,
        "top_p": 0.9,
        "max_tokens": 2048,
        "stream": False
    }

    headers = {
        "Authorization": f"Bearer {NVIDIA_API_KEY}",
        "Content-Type": "application/json",
        "User-Agent": (
            "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"
        )
    }

    try:
        resp = requests.post(
            NVIDIA_ENDPOINT,
            headers=headers,
            json=payload,
            timeout=60
        )
        if resp.status_code != 200:
            return jsonify({
                "ok": False,
                "error": f"NVIDIA HTTP {resp.status_code}: {resp.text[:180]}"
            }), 502

        j = resp.json()
        choices = j.get("choices") or []
        answer = ""
        if choices:
            msg = choices[0].get("message") or {}
            answer = msg.get("content") or choices[0].get("text") or ""

        if not answer:
            return jsonify({"ok": False, "error": "Model boş yanıt döndürdü."}), 502

        return jsonify({
            "ok": True,
            "answer": answer,
            "model": model
        })
    except requests.exceptions.Timeout:
        return jsonify({"ok": False, "error": "NVIDIA isteği zaman aşımına uğradı."}), 504
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)}), 500

def background_ping_loop():
    time.sleep(15)
    port = int(os.environ.get("PORT", "10000"))
    ping_url = (
        os.environ.get("PING_URL")
        or os.environ.get("RENDER_EXTERNAL_URL")
        or f"http://127.0.0.1:{port}/ping"
    )
    if not ping_url.rstrip("/").endswith("/ping"):
        ping_url = ping_url.rstrip("/") + "/ping"

    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36"
        )
    }

    while True:
        try:
            requests.get(ping_url, headers=headers, timeout=20)
        except Exception:
            pass
        time.sleep(300)  # Her 5 dakikada bir (300 sn) HTTP ping

_ping_started = False
def start_background_ping():
    global _ping_started
    if _ping_started:
        return
    _ping_started = True
    t = threading.Thread(target=background_ping_loop, daemon=True)
    t.start()

start_background_ping()

if __name__ == "__main__":
    port = int(os.environ.get("PORT", "10000"))
    app.run(host="0.0.0.0", port=port)
