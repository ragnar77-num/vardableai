# ============================================================================
# VARDABLE AI - FLASK PROXY v4
# API Key: SADECE client body'den gelir
# max_tokens: 16384 (desteklenen en yüksek)
# reasoning_content -> content fallback (düşünme başlığı temizlenir)
# ============================================================================
import os
import re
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
    return jsonify({"ok": True, "status": "alive", "model": MODEL, "time": time.strftime("%Y-%m-%d %H:%M:%S")})

def clean_reasoning(rc):
    if not rc:
        return ""
    text = str(rc).strip()

    header_patterns = [
        r"^Here'?s\s+a\s+thinking\s+process:?[\s\S]*?\n\n",
        r"^Thinking\s+Process:?[\s\S]*?\n\n",
        r"^Analysis:?[\s\S]*?\n\n",
        r"^Analiz:?[\s\S]*?\n\n",
        r"^Düşünme\s+süreci:?[\s\S]*?\n\n",
    ]
    for pat in header_patterns:
        new_text = re.sub(pat, "", text, count=1, flags=re.IGNORECASE).strip()
        if new_text != text and len(new_text) > 10:
            text = new_text
            break

    markers = [
        "Final Answer:", "Final answer:", "FINAL ANSWER:",
        "Answer:", "ANSWER:",
        "Cevap:", "CEVAP:", "Cevab:", "Yanıt:", "YANIT:",
        "Sonuc:", "Sonuç:", "SONUÇ:"
    ]
    for marker in markers:
        idx = text.rfind(marker)
        if idx != -1:
            tail = text[idx + len(marker):].strip()
            if len(tail) > 5:
                return tail

    paras = [p.strip() for p in re.split(r"\n{2,}", text) if p.strip()]
    if len(paras) > 1:
        for p in reversed(paras):
            if len(p) > 20 and not re.match(r"^\d+\.\s", p):
                return p
    return text

@app.route("/api/chat", methods=["POST", "OPTIONS"])
def api_chat():
    if request.method == "OPTIONS":
        return ("", 204)

    data = request.get_json(silent=True) or {}
    messages = data.get("messages") or []
    model = data.get("model") or MODEL
    client_key = (data.get("api_key") or "").strip()

    if not client_key:
        return jsonify({"ok": False, "error": "api_key body'de gonderilmedi."}), 400
    if not client_key.startswith("nvapi-") or len(client_key) < 20:
        return jsonify({"ok": False, "error": "api_key formati gecersiz."}), 400
    if not messages:
        return jsonify({"ok": False, "error": "Mesaj listesi bos."}), 400

    try:
        temperature = float(data.get("temperature", 0.8))
    except (ValueError, TypeError):
        temperature = 0.8
    temperature = max(0.0, min(temperature, 2.0))

    try:
        top_p = float(data.get("top_p", 0.9))
    except (ValueError, TypeError):
        top_p = 0.9
    top_p = max(0.0, min(top_p, 1.0))

    try:
        max_tokens = int(data.get("max_tokens", 16384))
    except (ValueError, TypeError):
        max_tokens = 16384
    max_tokens = max(1, min(max_tokens, 16384))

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
    print(f"[chat] -> NVIDIA key=...{key_tail} temp={temperature} max_tokens={max_tokens} msgs={len(messages)}")

    try:
        resp = requests.post(NVIDIA_ENDPOINT, headers=headers, json=payload, timeout=150)
        status = resp.status_code
        ms = int((time.time() - started) * 1000)

        try:
            j = resp.json()
        except Exception:
            j = None

        if status == 200 and j and j.get("choices"):
            msg = (j["choices"][0].get("message") or {})
            answer = (msg.get("content") or "").strip()
            if not answer and j["choices"][0].get("text"):
                answer = str(j["choices"][0].get("text")).strip()
            if not answer and msg.get("reasoning_content"):
                answer = clean_reasoning(msg.get("reasoning_content"))
                print(f"[chat] content bos -> reasoning'ten cikarildi (len={len(answer)})")

            if answer:
                print(f"[chat] <- OK {status} {ms}ms answer_len={len(answer)}")
                return jsonify({
                    "ok": True,
                    "answer": answer,
                    "model": model,
                    "key_tail": key_tail,
                    "key_len": key_len,
                    "params": {"temperature": temperature, "top_p": top_p, "max_tokens": max_tokens}
                })

            return jsonify({
                "ok": False,
                "error": "Model bu istek icin cevap uretemedi. Lutfen soruyu kisaltip tekrar deneyin.",
                "key_tail": key_tail,
                "nvidia_status": status
            }), 502

        err_detail = ""
        if j and j.get("error"):
            err_detail = j["error"] if isinstance(j["error"], str) else str(j["error"])
        elif j and j.get("detail"):
            err_detail = str(j["detail"])
        elif j and j.get("title"):
            err_detail = str(j["title"])
        else:
            err_detail = resp.text[:300]

        print(f"[chat] <- FAIL {status} {ms}ms err={err_detail[:140]}")
        return jsonify({
            "ok": False,
            "error": f"NVIDIA HTTP {status}: {err_detail}",
            "key_tail": key_tail,
            "key_len": key_len,
            "nvidia_status": status
        }), 502

    except requests.exceptions.Timeout:
        return jsonify({"ok": False, "error": "NVIDIA istegi zaman asimina ugradi (150s)."}), 504
    except Exception as e:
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
    threading.Thread(target=background_ping_loop, daemon=True).start()

start_background_ping()

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 10000))
    print(f"Vardable AI v4 (Flask) running on 0.0.0.0:{port}")
    print(f"Model: {MODEL}")
    print("Max tokens: 16384")
    app.run(host="0.0.0.0", port=port)
