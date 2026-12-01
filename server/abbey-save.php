<?php
// Receives the rebuilt abbey-data.json (from the GitHub job or the admin tool)
// and saves it to wp-content/uploads/abbey-data.json.
//
// Put this file in the top folder of the WordPress site, next to wp-config.php,
// and change the token below to a long random password of your own. Use the
// same password as the ABBEY_SAVE_TOKEN secret on GitHub.

$ABBEY_TOKEN = 'CHANGE-ME';

// ─────────────────────────────────────────────────────────────────────────────
header('Content-Type: application/json');
header('Cache-Control: no-store');

function fail($code, $msg) { http_response_code($code); echo json_encode(['error' => $msg]); exit; }

if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail(405, 'POST only');
if ($ABBEY_TOKEN === 'CHANGE-ME' || strlen($ABBEY_TOKEN) < 16) fail(500, 'Set a token of 16+ characters in abbey-save.php first');

$sent = $_SERVER['HTTP_X_ABBEY_TOKEN'] ?? '';
if (!is_string($sent) || !hash_equals($ABBEY_TOKEN, $sent)) fail(403, 'Bad token');

$body = file_get_contents('php://input');
if ($body === false || $body === '') fail(400, 'Empty body (if the file is large, raise post_max_size on the host)');

$data = json_decode($body, true);
if (!is_array($data) || !isset($data['sets'], $data['players']) || !is_array($data['sets']) || !is_array($data['players'])) {
  fail(400, 'Body is not abbey data JSON');
}
if (count($data['sets']) < 100) fail(400, 'Refusing to save: only ' . count($data['sets']) . ' sets (looks broken)');

$dir = __DIR__ . '/wp-content/uploads';
$file = $dir . '/abbey-data.json';
$tmp = $file . '.tmp';

if (file_exists($file)) @copy($file, $dir . '/abbey-data.prev.json');   // one-step undo
if (file_put_contents($tmp, $body, LOCK_EX) === false || !rename($tmp, $file)) fail(500, 'Could not write ' . $file);

echo json_encode([
  'ok' => true,
  'total_sets' => count($data['sets']),
  'total_players' => count($data['players']),
  'last_event' => $data['last_event'] ?? null,
]);
