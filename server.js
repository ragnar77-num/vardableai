// ============================================================================
// VARDABLE AI - SERVER PROXY v4
// API Key: SADECE client body'den gelir
// max_tokens: 16384 (desteklenen en yüksek)
// reasoning_content -> content fallback (düşünme başlığı temizlenir)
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
app.use(express.json({ limit: "15mb" }));
app.use(express.static(__dirname));

app.get("/", (req, res) => res.sendFile(path.join(__dirname, "index.html")));
app.get("/ping", (req, res) => res.json({ ok: true, status: "alive", model: MODEL, time: new Date().toISOString() }));

function cleanReasoning(rc) {
  if (!rc) return "";
  let text = String(rc).trim();

  const headerPatterns = [
    /^Here'?s\s+a\s+thinking\s+process:?[\s\S]*?\n\n/i,
    /^Thinking\s+Process:?[\s\S]*?\n\n/i,
    /^Analysis:?[\s\S]*?\n\n/i,
    /^Analiz:?[\s\S]*?\n\n/i,
    /^Düşünme\s+süreci:?[\s\S]*?\n\n/i
  ];
  for (const pat of headerPatterns) {
    const before = text;
    text = text.replace(pat, "").trim();
    if (text !== before && text.length > 10) break;
  }

  const markers = [
    "Final Answer:", "Final answer:", "FINAL ANSWER:",
    "Answer:", "ANSWER:",
    "Cevap:", "CEVAP:", "Cevab:", "Yanıt:", "YANIT:", "Sonuc:", "Sonuç:", "SONUÇ:"
  ];
  for (const marker of markers) {
    const idx = text.lastIndexOf(marker);
    if (idx !== -1) {
      const tail = text.slice(idx + marker.length).trim();
      if (tail.length > 5) return tail;
    }
  }

  const paras = text.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
  if (paras.length > 1) {
    for (let i = paras.length - 1; i >= 0; i--) {
      const p = paras[i];
      if (p.length > 20 && !/^\d+\.\s/.test(p)) return p;
    }
  }
  return text;
}

app.post("/api/chat", (req, res) => {
  const body = req.body || {};
  const messages = body.messages;
  const model = body.model || MODEL;
  const clientKey = typeof body.api_key === "string" ? body.api_key.trim() : "";

  if (!clientKey) return res.status(400).json({ ok: false, error: "api_key body'de gönderilmedi." });
  if (!clientKey.startsWith("nvapi-") || clientKey.length < 20) return res.status(400).json({ ok: false, error: "api_key formatı geçersiz." });
  if (!Array.isArray(messages) || messages.length === 0) return res.status(400).json({ ok: false, error: "Mesaj listesi boş." });

  const temperature = typeof body.temperature === "number" ? Math.min(Math.max(body.temperature, 0), 2.0) : 0.8;
  const top_p = typeof body.top_p === "number" ? Math.min(Math.max(body.top_p, 0), 1.0) : 0.9;
  const max_tokens = typeof body.max_tokens === "number" ? Math.min(Math.max(body.max_tokens, 1), 16384) : 16384;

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

  console.log(`[chat] -> NVIDIA key=...${keyTail} temp=${temperature} max_tokens=${max_tokens} msgs=${messages.length}`);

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
        if (!answer && parsed.choices[0].text) answer = String(parsed.choices[0].text).trim();
        if (!answer && msg.reasoning_content) {
          answer = cleanReasoning(msg.reasoning_content);
          console.log(`[chat] content bos -> reasoning'ten cikarildi (len=${answer.length})`);
        }
        if (answer && answer.length > 0) {
          console.log(`[chat] <- OK ${status} ${ms}ms answer_len=${answer.length}`);
          return res.json({ ok: true, answer, model, key_tail: keyTail, key_len: keyLen, params: { temperature, top_p, max_tokens } });
        }
        return res.status(502).json({ ok: false, error: "Model bu istek için cevap üretemedi. Lütfen soruyu kısaltıp tekrar deneyin.", key_tail: keyTail, nvidia_status: status });
      }

      let errDetail = "";
      if (parsed && parsed.error) errDetail = typeof parsed.error === "string" ? parsed.error : JSON.stringify(parsed.error);
      else if (parsed && parsed.detail) errDetail = String(parsed.detail);
      else if (parsed && parsed.title) errDetail = String(parsed.title);
      else errDetail = data.slice(0, 300);

      console.log(`[chat] <- FAIL ${status} ${ms}ms err=${errDetail.slice(0, 140)}`);
      return res.status(502).json({ ok: false, error: `NVIDIA HTTP ${status}: ${errDetail}`, key_tail: keyTail, key_len: keyLen, nvidia_status: status });
    });
  });

  upstream.on("error", (err) => {
    console.log("[chat] network error:", err.message);
    res.status(500).json({ ok: false, error: "NVIDIA bağlantı hatası: " + err.message });
  });

  upstream.setTimeout(150000, () => upstream.destroy(new Error("İstek zaman aşımına uğradı (150s)")));

  upstream.write(payload);
  upstream.end();
});

function startKeepAlive() {
  const target = process.env.RENDER_EXTERNAL_URL || process.env.KEEPALIVE_URL;
  if (!target) return;
  const pingUrl = target.replace(/\/+$/, "") + "/ping";
  const lib = pingUrl.startsWith("https") ? https : http;
  console.log("[keepalive] Hedef:", pingUrl);
  setInterval(() => {
    try { lib.get(pingUrl, (r) => console.log(`[keepalive] ${new Date().toISOString()} HTTP ${r.statusCode}`)).on("error", () => {}); } catch (e) {}
  }, 5 * 60 * 1000);
}

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Vardable AI v4 (Node) running on 0.0.0.0:${PORT}`);
  console.log(`Model: ${MODEL}`);
  console.log(`Max tokens: 16384`);
  startKeepAlive();
});
