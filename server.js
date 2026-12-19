// ============================================================================
// VARDABLE AI - SERVER PROXY v3
// API Key: SADECE client body'den gelir (fallback yok)
// reasoning_content -> content fallback (düşünme süreci gizlenir)
// ============================================================================
const express = require('express');
const cors = require('cors');
const path = require('path');
const https = require('https');
const http = require('http');

const app = express();
const PORT = process.env.PORT || 3000;

const MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b";
const NVIDIA_HOST = "integrate.api.nvidia.com";
const NVIDIA_PATH = "/v1/chat/completions";

app.use(cors());
app.use(express.json({ limit: "10mb" }));
app.use(express.static(__dirname));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/ping", (req, res) => {
  res.json({
    ok: true,
    status: "alive",
    model: MODEL,
    time: new Date().toISOString()
  });
});

function extractAnswerFromReasoning(rc) {
  if (!rc) return "";
  const text = String(rc);
  const markers = [
    "Final Answer:", "Final answer:", "FINAL ANSWER:",
    "Answer:", "ANSWER:",
    "Cevap:", "CEVAP:", "Cevab:", "Yanıt:", "YANIT:", "Sonuc:", "Sonuç:", "SONUÇ:"
  ];
  for (const marker of markers) {
    const idx = text.lastIndexOf(marker);
    if (idx !== -1) {
      const tail = text.slice(idx + marker.length).trim();
      if (tail.length > 0) return tail;
    }
  }
  return "";
}

app.post("/api/chat", (req, res) => {
  const body = req.body || {};
  const messages = body.messages;
  const model = body.model || MODEL;
  const clientKey = typeof body.api_key === "string" ? body.api_key.trim() : "";

  if (!clientKey) {
    console.log("[chat] 400 - api_key body'de yok");
    return res.status(400).json({ ok: false, error: "api_key body'de gönderilmedi." });
  }

  if (!clientKey.startsWith("nvapi-") || clientKey.length < 20) {
    console.log("[chat] 400 - api_key formatı geçersiz, len:", clientKey.length);
    return res.status(400).json({ ok: false, error: "api_key formatı geçersiz (nvapi- ile başlamalı)." });
  }

  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ ok: false, error: "Mesaj listesi boş." });
  }

  const temperature = typeof body.temperature === "number"
    ? Math.min(Math.max(body.temperature, 0), 2.0)
    : 1.0;

  const top_p = typeof body.top_p === "number"
    ? Math.min(Math.max(body.top_p, 0), 1.0)
    : 0.95;

  const max_tokens = typeof body.max_tokens === "number"
    ? Math.min(Math.max(body.max_tokens, 1), 8192)
    : 4096;

  const payload = JSON.stringify({
    model: model,
    messages: messages,
    temperature: temperature,
    top_p: top_p,
    max_tokens: max_tokens,
    stream: false
  });

  const options = {
    hostname: NVIDIA_HOST,
    path: NVIDIA_PATH,
    method: "POST",
    headers: {
      "Authorization": "Bearer " + clientKey,
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(payload),
      "Accept": "application/json",
      "User-Agent": "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"
    }
  };

  const started = Date.now();
  const keyTail = clientKey.slice(-8);
  const keyLen = clientKey.length;

  console.log(`[chat] → NVIDIA | key=...${keyTail} len=${keyLen} | temp=${temperature} top_p=${top_p} max_tokens=${max_tokens} | msgs=${messages.length}`);

  const upstream = https.request(options, (upRes) => {
    let data = "";
    upRes.on("data", (chunk) => { data += chunk.toString(); });
    upRes.on("end", () => {
      const status = upRes.statusCode || 500;
      const ms = Date.now() - started;
      let parsed = null;
      try { parsed = JSON.parse(data); } catch (e) {}

      if (status >= 200 && status < 300 && parsed && parsed.choices && parsed.choices[0]) {
        const msg = parsed.choices[0].message || {};
        let answer = (msg.content || "").trim();
        if (!answer && parsed.choices[0].text) {
          answer = String(parsed.choices[0].text).trim();
        }
        // content boşsa reasoning_content içinden cevap ayıkla
        if (!answer && msg.reasoning_content) {
          answer = extractAnswerFromReasoning(msg.reasoning_content);
        }
        if (answer) {
          console.log(`[chat] ← OK ${status} ${ms}ms key=...${keyTail} | answer_len=${answer.length}`);
          return res.json({
            ok: true,
            answer,
            model,
            key_tail: keyTail,
            key_len: keyLen,
            params: { temperature, top_p, max_tokens }
          });
        }
        console.log(`[chat] ← FAIL ${status} ${ms}ms key=...${keyTail} - content bos, reasoning parse edilemedi`);
        return res.status(502).json({
          ok: false,
          error: "Model cevap üretmedi (content boş). Lütfen tekrar deneyin.",
          key_tail: keyTail,
          key_len: keyLen,
          nvidia_status: status
        });
      }

      let errDetail = "";
      if (parsed && parsed.error) {
        errDetail = typeof parsed.error === "string" ? parsed.error : JSON.stringify(parsed.error);
      } else if (parsed && parsed.detail) {
        errDetail = String(parsed.detail);
      } else if (parsed && parsed.title) {
        errDetail = String(parsed.title);
      } else {
        errDetail = data.slice(0, 300);
      }

      console.log(`[chat] ← FAIL ${status} ${ms}ms key=...${keyTail} err=${errDetail.slice(0, 140)}`);
      return res.status(502).json({
        ok: false,
        error: `NVIDIA HTTP ${status}: ${errDetail}`,
        key_tail: keyTail,
        key_len: keyLen,
        nvidia_status: status
      });
    });
  });

  upstream.on("error", (err) => {
    console.log("[chat] ← network error:", err.message);
    res.status(500).json({ ok: false, error: "NVIDIA bağlantı hatası: " + err.message });
  });

  upstream.setTimeout(120000, () => {
    upstream.destroy(new Error("İstek zaman aşımına uğradı (120s)"));
  });

  upstream.write(payload);
  upstream.end();
});

function startKeepAlive() {
  const target = process.env.RENDER_EXTERNAL_URL || process.env.KEEPALIVE_URL;
  if (!target) {
    console.log("[keepalive] RENDER_EXTERNAL_URL yok, ping devre dışı.");
    return;
  }
  const pingUrl = target.replace(/\/+$/, "") + "/ping";
  const lib = pingUrl.startsWith("https") ? https : http;
  console.log("[keepalive] Hedef:", pingUrl);
  setInterval(() => {
    try {
      lib.get(pingUrl, (r) => {
        console.log(`[keepalive] ${new Date().toISOString()} → HTTP ${r.statusCode}`);
      }).on("error", (e) => {
        console.log("[keepalive] hata:", e.message);
      });
    } catch (e) {}
  }, 5 * 60 * 1000);
}

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Vardable AI v3 (Node) running on 0.0.0.0:${PORT}`);
  console.log(`Model: ${MODEL}`);
  console.log(`API Key source: CLIENT BODY ONLY (no fallback, no env)`);
  console.log(`Params: temperature, top_p, max_tokens from CLIENT BODY`);
  console.log(`Reasoning fallback: ENABLED`);
  startKeepAlive();
});
