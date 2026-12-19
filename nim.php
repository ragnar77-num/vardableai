<?php
error_reporting(0);
ini_set('display_errors', 0);
ini_set('default_socket_timeout', 120);

header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Headers: Content-Type, Authorization');
header('Access-Control-Allow-Methods: POST, GET, OPTIONS');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

define('BASE_DIR', __DIR__);

function loadEnvFile($path) {
    $vars = [];
    if (!file_exists($path)) return $vars;
    $lines = @file($path, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
    if (!$lines) return $vars;
    foreach ($lines as $line) {
        $line = trim($line);
        if ($line === '' || strpos($line, '#') === 0) continue;
        $parts = explode('=', $line, 2);
        if (count($parts) === 2) {
            $vars[trim($parts[0])] = trim($parts[1], " \t\n\r\0\x0B\"'");
        }
    }
    return $vars;
}

$ENV = loadEnvFile(BASE_DIR . '/.env');
$API_KEY = !empty($ENV['NVIDIA_API_KEY'])
    ? $ENV['NVIDIA_API_KEY']
    : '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';

$MODEL = 'nvidia/nemotron-3.5-lightning-30b-a3b';
$ENDPOINT = 'https://integrate.api.nvidia.com/v1/chat/completions';

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode([
        'ok' => true,
        'status' => 'alive',
        'model' => $MODEL,
        'time' => date('Y-m-d H:i:s')
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

$rawInput = file_get_contents('php://input');
$input = json_decode($rawInput, true);
if (!is_array($input)) $input = [];

$messages = $input['messages'] ?? [];
$stream = !empty($input['stream']);

if (empty($messages) || !is_array($messages)) {
    header('Content-Type: application/json; charset=utf-8');
    http_response_code(400);
    echo json_encode(['ok' => false, 'error' => 'Mesaj listesi bos.'], JSON_UNESCAPED_UNICODE);
    exit;
}

$payload = [
    'model' => $MODEL,
    'messages' => $messages,
    'temperature' => 0.6,
    'top_p' => 0.9,
    'max_tokens' => 2048,
    'stream' => $stream
];

$userAgent = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

// 1) STREAMING MODU (SSE passthrough)
if ($stream && function_exists('curl_init')) {
    while (ob_get_level()) { @ob_end_clean(); }
    header('Content-Type: text/event-stream; charset=utf-8');
    header('Cache-Control: no-cache');
    header('X-Accel-Buffering: no');

    $ch = curl_init($ENDPOINT);
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => json_encode($payload),
        CURLOPT_HTTPHEADER => [
            'Authorization: Bearer ' . $API_KEY,
            'Content-Type: application/json',
            'Accept: text/event-stream'
        ],
        CURLOPT_USERAGENT => $userAgent,
        CURLOPT_TIMEOUT => 120,
        CURLOPT_CONNECTTIMEOUT => 15,
        CURLOPT_SSL_VERIFYPEER => false,
        CURLOPT_SSL_VERIFYHOST => 0,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_WRITEFUNCTION => function ($ch, $chunk) {
            echo $chunk;
            @ob_flush();
            @flush();
            return strlen($chunk);
        }
    ]);
    curl_exec($ch);
    curl_close($ch);
    exit;
}

// 2) JSON MODU (varsayilan, en guvenilir)
$responseBody = null;
$httpCode = 0;
$curlErr = '';

if (function_exists('curl_init')) {
    $ch = curl_init($ENDPOINT);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => json_encode($payload),
        CURLOPT_HTTPHEADER => [
            'Authorization: Bearer ' . $API_KEY,
            'Content-Type: application/json',
            'Accept: application/json'
        ],
        CURLOPT_USERAGENT => $userAgent,
        CURLOPT_TIMEOUT => 120,
        CURLOPT_CONNECTTIMEOUT => 15,
        CURLOPT_SSL_VERIFYPEER => false,
        CURLOPT_SSL_VERIFYHOST => 0,
        CURLOPT_FOLLOWLOCATION => true
    ]);
    $responseBody = curl_exec($ch);
    $httpCode = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $curlErr = curl_error($ch);
    curl_close($ch);
}

// cURL basarisizsa file_get_contents fallback
if (!$responseBody) {
    $opts = [
        'http' => [
            'method' => 'POST',
            'header' => "Authorization: Bearer {$API_KEY}\r\nContent-Type: application/json\r\nUser-Agent: {$userAgent}\r\n",
            'content' => json_encode($payload),
            'timeout' => 120,
            'ignore_errors' => true
        ],
        'ssl' => [
            'verify_peer' => false,
            'verify_peer_name' => false
        ]
    ];
    $context = stream_context_create($opts);
    $responseBody = @file_get_contents($ENDPOINT, false, $context);
    if (isset($http_response_header[0]) && preg_match('/\s(\d{3})\s/', $http_response_header[0], $m)) {
        $httpCode = (int) $m[1];
    }
}

header('Content-Type: application/json; charset=utf-8');

if (!$responseBody) {
    http_response_code(502);
    echo json_encode([
        'ok' => false,
        'error' => 'NVIDIA sunucusuna baglanilamadi. ' . ($curlErr ?: 'cURL/Ag hatasi')
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

$decoded = json_decode($responseBody, true);

if ($httpCode >= 400 || !is_array($decoded)) {
    http_response_code(502);
    echo json_encode([
        'ok' => false,
        'error' => 'NVIDIA HTTP ' . $httpCode . ' ' . substr($responseBody, 0, 200)
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

$answer = '';
if (!empty($decoded['choices'][0]['message']['content'])) {
    $answer = $decoded['choices'][0]['message']['content'];
} elseif (!empty($decoded['choices'][0]['text'])) {
    $answer = $decoded['choices'][0]['text'];
}

if (trim($answer) === '') {
    http_response_code(502);
    echo json_encode(['ok' => false, 'error' => 'Model bos yanit dondurdu.'], JSON_UNESCAPED_UNICODE);
    exit;
}

echo json_encode([
    'ok' => true,
    'answer' => $answer,
    'model' => $MODEL
], JSON_UNESCAPED_UNICODE);
exit;
