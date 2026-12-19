# ============================================================================
# VARDABLE AI - FLASK PROXY v3
# API Key: SADECE client body'den gelir (fallback yok)
# temperature, top_p, max_tokens: client body'den okunur (max değerler)
# ============================================================================
import os
import time
import threading
import requests
from flask import Flask, request, jsonify, send_from_directory

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b"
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
        "model": MODEL,
        "time": time.strftime("%Y-%m-%d %H:%M:%S")
    })

@app.route("/api/chat", methods=["POST", "OPTIONS"])
def api_chat():
    if request.method == "OPTIONS":
        return ("", 204)

    data = request.get_json(silent=True) or {}
    messages = data.get("messages") or []
    model = data.get("model") or MODEL
    client_key = (data.get("api_key") or "").strip()

    # api_key SADECE body'den gelir
    if not client_key:
        print("[chat] 400 - api_key body'de yok")
        return jsonify({"ok": False, "error": "api_key body'de gonderilmedi."}), 400

    if not client_key.startswith("nvapi-") or len(client_key) < 20:
        print(f"[chat] 400 - api_key formati gecersiz, len={len(client_key)}")
        return jsonify({"ok": False, "error": "api_key formati gecersiz (nvapi- ile baslamali)."}), 400

    if not messages:
        return jsonify({"ok": False, "error": "Mesaj listesi bos."}), 400

    # Client'tan gelen parametreleri al, max değerlerle clamp
    try:
        temperature = float(data.get("temperature", 2.0))
    except (ValueError, TypeError):
        temperature = 2.0
    temperature = max(0.0, min(temperature, 2.0))

    try:
        top_p = float(data.get("top_p", 1.0))
    except (ValueError, TypeError):
        top_p = 1.0
    top_p = max(0.0, min(top_p, 1.0))

    try:
        max_tokens = int(data.get("max_tokens", 8192))
    except (ValueError, TypeError):
        max_tokens = 8192
    max_tokens = max(1, min(max_tokens, 8192))

    payload = {
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "top_p": top_p,
        "max_tokens": max_tokens,
        "stream": False
    }

    headers = {
        "Authorization": f"Bearer {client_key}",
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": (
            "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"
        )
    }

    key_tail = client_key[-8:]
    key_len = len(client_key)
    started = time.time()
    print(f"[chat] -> NVIDIA | key=...{key_tail} len={key_len} | temp={temperature} top_p={top_p} max_tokens={max_tokens} | msgs={len(messages)}")

    try:
        resp = requests.post(NVIDIA_ENDPOINT, headers=headers, json=payload, timeout=120)
        status = resp.status_code
        ms = int((time.time() - started) * 1000)

        try:
            j = resp.json()
        except Exception:
            j = None

        if status == 200 and j and j.get("choices"):
            msg = (j["choices"][0].get("message") or {})
            answer = msg.get("content") or j["choices"][0].get("text") or ""
            if answer:
                print(f"[chat] <- OK {status} {ms}ms key=...{key_tail}")
                return jsonify({
                    "ok": True,
                    "answer": answer,
                    "model": model,
                    "key_tail": key_tail,
                    "key_len": key_len,
                    "params": {
                        "temperature": temperature,
                        "top_p": top_p,
                        "max_tokens": max_tokens
                    }
                })

        err_detail = ""
        if j and j.get("error"):
            err_detail = j["error"] if isinstance(j["error"], str) else str(j["error"])
        elif j and j.get("detail"):
            err_detail = str(j["detail"])
        elif j and j.get("title"):
            err_detail = str(j["title"])
        else:
            err_detail = resp.text[:300]

        print(f"[chat] <- FAIL {status} {ms}ms key=...{key_tail} err={err_detail[:140]}")
        return jsonify({
            "ok": False,
            "error": f"NVIDIA HTTP {status}: {err_detail}",
            "key_tail": key_tail,
            "key_len": key_len,
            "nvidia_status": status
        }), 502

    except requests.exceptions.Timeout:
        print(f"[chat] <- timeout key=...{key_tail}")
        return jsonify({"ok": False, "error": "NVIDIA istegi zaman asimina ugradi (120s)."}), 504
    except Exception as e:
        print(f"[chat] <- exception key=...{key_tail}: {e}")
        return jsonify({"ok": False, "error": str(e)}), 500

def background_ping_loop():
    time.sleep(15)
    port = int(os.environ.get("PORT", "10000"))
    ping_url = os.environ.get("RENDER_EXTERNAL_URL") or f"http://127.0.0.1:{port}"
    if not ping_url.rstrip("/").endswith("/ping"):
        ping_url = ping_url.rstrip("/") + "/ping"

    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122.0 Safari/537.36"}
    print(f"[keepalive] Hedef: {ping_url}")

    while True:
        try:
            r = requests.get(ping_url, headers=headers, timeout=20)
            print(f"[keepalive] {time.strftime('%Y-%m-%d %H:%M:%S')} -> HTTP {r.status_code}")
        except Exception as e:
            print(f"[keepalive] hata: {e}")
        time.sleep(300)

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
    port = int(os.environ.get("PORT", 10000))
    print(f"Vardable AI v3 (Flask) running on 0.0.0.0:{port}")
    print(f"Model: {MODEL}")
    print(f"API Key source: CLIENT BODY ONLY (no env, no fallback)")
    print(f"Params: temperature, top_p, max_tokens from CLIENT BODY (max: 2.0 / 1.0 / 8192)")
    app.run(host="0.0.0.0", port=port)
