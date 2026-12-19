// ============================================================================
// VARDABLE AI - SERVER PROXY (CORS Fix + Render Keep-Alive)
// Model: nvidia/nemotron-3.5-lightning-30b-a3b
// ============================================================================
const express = require('express');
const cors = require('cors');
const path = require('path');
const https = require('https');
const http = require('http');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;

const DEFAULT_API_KEY = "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";
const MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b";
const NVIDIA_HOST = "integrate.api.nvidia.com";
const NVIDIA_PATH = "/v1/chat/completions";

// .env dosyası varsa oku (opsiyonel)
function loadEnvFile() {
  const envPath = path.join(__dirname, ".env");
  if (!fs.existsSync(envPath)) return;
  try {
    const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const t = line.trim();
      if (!t || t.startsWith("#") || !t.includes("=")) continue;
      const i = t.indexOf("=");
      const k = t.slice(0, i).trim();
      const v = t.slice(i + 1).trim().replace(/^["']|["']$/g, "");
      if (!process.env[k]) process.env[k] = v;
    }
  } catch (e) {}
}
loadEnvFile();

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

app.post("/api/chat", (req, res) => {
  const body = req.body || {};
  const messages = body.messages;
  const model = body.model || MODEL;
  const clientKey = typeof body.api_key === "string" ? body.api_key.trim() : "";
  const apiKey = clientKey || process.env.NVIDIA_API_KEY || DEFAULT_API_KEY;

  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ ok: false, error: "Mesaj listesi boş." });
  }

  const payload = JSON.stringify({
    model: model,
    messages: messages,
    temperature: 0.6,
    top_p: 0.9,
    max_tokens: 2048,
    stream: false
  });

  const options = {
    hostname: NVIDIA_HOST,
    path: NVIDIA_PATH,
    method: "POST",
    headers: {
      "Authorization": "Bearer " + apiKey,
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(payload),
      "Accept": "application/json",
      "User-Agent": "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"
    }
  };

  const started = Date.now();

  const upstream = https.request(options, (upRes) => {
    let data = "";
    upRes.on("data", (chunk) => { data += chunk.toString(); });
    upRes.on("end", () => {
      const status = upRes.statusCode || 500;
      let parsed = null;
      try { parsed = JSON.parse(data); } catch (e) {}

      if (status >= 200 && status < 300 && parsed && parsed.choices && parsed.choices[0]) {
        const msg = parsed.choices[0].message || {};
        const answer = msg.content || parsed.choices[0].text || "";
        if (answer) {
          console.log(`[chat] OK ${status} ${Date.now() - started}ms`);
          return res.json({ ok: true, answer, model });
        }
      }

      let errDetail = "";
      if (parsed && parsed.error) {
        errDetail = typeof parsed.error === "string" ? parsed.error : JSON.stringify(parsed.error);
      } else {
        errDetail = data.slice(0, 300);
      }

      console.log(`[chat] FAIL ${status} ${Date.now() - started}ms`);
      return res.status(502).json({
        ok: false,
        error: `NVIDIA HTTP ${status}: ${errDetail}`
      });
    });
  });

  upstream.on("error", (err) => {
    console.log("[chat] network error:", err.message);
    res.status(500).json({ ok: false, error: "NVIDIA bağlantı hatası: " + err.message });
  });

  upstream.setTimeout(60000, () => {
    upstream.destroy(new Error("İstek zaman aşımına uğradı (60s)"));
  });

  upstream.write(payload);
  upstream.end();
});

// Her 5 dakikada bir kendine ping (Render uyanık kalsın)
function startKeepAlive() {
  const target = process.env.RENDER_EXTERNAL_URL || process.env.KEEPALIVE_URL;
  if (!target) {
    console.log("[keepalive] RENDER_EXTERNAL_URL tanımlı değil, ping devre dışı.");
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
  console.log(`Vardable AI running on 0.0.0.0:${PORT}`);
  console.log(`Model: ${MODEL}`);
  startKeepAlive();
});
