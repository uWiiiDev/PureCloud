<?php
declare(strict_types=1);

require_once __DIR__ . '/src/bootstrap.php';

use Cloud\Auth;
use Cloud\Database;
use Cloud\UserManager;

Auth::sendSecurityHeaders();
Auth::startSession();

$cfgPath = __DIR__ . '/storage/oidc_config.php';
if (!is_file($cfgPath)) {
    http_response_code(404);
    exit('OIDC SSO ist nicht konfiguriert.');
}

$cfg = require $cfgPath;
if (!is_array($cfg) || empty($cfg['issuer']) || empty($cfg['client_id']) || empty($cfg['client_secret'])) {
    http_response_code(404);
    exit('OIDC SSO ist unvollständig konfiguriert.');
}

function oidc_b64url(string $bin): string {
    return rtrim(strtr(base64_encode($bin), '+/', '-_'), '=');
}

function oidc_http_json(string $url, ?array $postFields = null, ?string $bearerToken = null): array {
    $ch = curl_init($url);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_TIMEOUT, 15);
    $headers = ['Accept: application/json'];
    if ($postFields !== null) {
        curl_setopt($ch, CURLOPT_POST, true);
        curl_setopt($ch, CURLOPT_POSTFIELDS, http_build_query($postFields));
        $headers[] = 'Content-Type: application/x-www-form-urlencoded';
    }
    if ($bearerToken !== null) {
        $headers[] = 'Authorization: Bearer ' . $bearerToken;
    }
    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    $raw = curl_exec($ch);
    $status = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err = curl_error($ch);
    curl_close($ch);

    if ($raw === false || $status >= 400) {
        throw new RuntimeException('OIDC HTTP Fehler (' . $status . '): ' . ($err ?: substr((string)$raw, 0, 180)));
    }
    $decoded = json_decode((string)$raw, true);
    if (!is_array($decoded)) {
        throw new RuntimeException('Ungültige JSON-Antwort vom OIDC-Provider.');
    }
    return $decoded;
}

function oidc_fail(string $msg): never {
    header('Location: /?sso_error=' . rawurlencode($msg), true, 302);
    exit;
}

$action = (string)($_GET['action'] ?? 'login');

try {
    $disc = oidc_http_json(rtrim((string)$cfg['issuer'], '/') . '/.well-known/openid-configuration');

    if ($action === 'login') {
        $state = oidc_b64url(random_bytes(24));
        $verifier = oidc_b64url(random_bytes(32));
        $challenge = oidc_b64url(hash('sha256', $verifier, true));

        $_SESSION['oidc_state'] = $state;
        $_SESSION['oidc_verifier'] = $verifier;
        $_SESSION['oidc_started_at'] = time();

        $params = http_build_query([
            'client_id'             => $cfg['client_id'],
            'response_type'         => 'code',
            'scope'                 => 'openid profile email groups',
            'redirect_uri'          => $cfg['redirect_uri'],
            'state'                 => $state,
            'code_challenge'        => $challenge,
            'code_challenge_method' => 'S256',
        ]);

        header('Location: ' . $disc['authorization_endpoint'] . '?' . $params, true, 302);
        exit;
    }

    if ($action === 'callback') {
        if (!empty($_GET['error'])) {
            oidc_fail((string)($_GET['error_description'] ?? $_GET['error']));
        }
        $code = (string)($_GET['code'] ?? '');
        $state = (string)($_GET['state'] ?? '');
        $expectedState = (string)($_SESSION['oidc_state'] ?? '');
        $verifier = (string)($_SESSION['oidc_verifier'] ?? '');
        $startedAt = (int)($_SESSION['oidc_started_at'] ?? 0);

        unset($_SESSION['oidc_state'], $_SESSION['oidc_verifier'], $_SESSION['oidc_started_at']);

        if ($code === '' || $state === '' || $expectedState === '' || !hash_equals($expectedState, $state) || (time() - $startedAt) > 300) {
            oidc_fail('Ungültige oder abgelaufene SSO-Anfrage. Bitte erneut versuchen.');
        }

        $tokenData = oidc_http_json($disc['token_endpoint'], [
            'grant_type'    => 'authorization_code',
            'code'          => $code,
            'redirect_uri'  => $cfg['redirect_uri'],
            'client_id'     => $cfg['client_id'],
            'client_secret' => $cfg['client_secret'],
            'code_verifier' => $verifier,
        ]);

        if (empty($tokenData['access_token'])) {
            oidc_fail('Kein Zugriffstoken vom SSO-Anbieter erhalten.');
        }

        $userinfo = oidc_http_json($disc['userinfo_endpoint'], null, (string)$tokenData['access_token']);
        $rawUsername = (string)($userinfo['preferred_username'] ?? $userinfo['nickname'] ?? '');
        if ($rawUsername === '' && !empty($userinfo['email'])) {
            $rawUsername = explode('@', (string)$userinfo['email'])[0];
        }
        $username = strtolower(preg_replace('/[^a-zA-Z0-9._-]/', '_', trim($rawUsername)));
        if ($username === '') {
            oidc_fail('Konnte keinen Benutzernamen aus dem SSO-Profil lesen.');
        }

        $displayName = trim((string)($userinfo['name'] ?? $username)) ?: $username;
        $email = trim((string)($userinfo['email'] ?? ''));
        $groups = array_map('strtolower', is_array($userinfo['groups'] ?? null) ? $userinfo['groups'] : []);
        $adminGroups = array_map('strtolower', (array)($cfg['admin_groups'] ?? ['admins']));
        $role = count(array_intersect($groups, $adminGroups)) > 0 ? 'admin' : 'user';

        $pdo = Database::get();
        $stmt = $pdo->prepare('SELECT id, is_active FROM users WHERE LOWER(username) = ? LIMIT 1');
        $stmt->execute([$username]);
        $existing = $stmt->fetch(PDO::FETCH_ASSOC);

        if ($existing) {
            if ((int)$existing['is_active'] !== 1) {
                oidc_fail('Ihr PureCloud-Konto ist deaktiviert.');
            }
            $userId = (int)$existing['id'];
            $upd = $pdo->prepare('UPDATE users SET display_name = ?, role = ?, email = COALESCE(NULLIF(?, ""), email) WHERE id = ?');
            $upd->execute([$displayName, $role, $email, $userId]);
        } else {
            $randomPw = bin2hex(random_bytes(20)) . 'Aa1!';
            $userId = UserManager::createUser($username, $displayName, $randomPw, $role, 0);
            if ($email !== '') {
                $pdo->prepare('UPDATE users SET email = ?, auth_source = ? WHERE id = ?')->execute([$email, 'oidc', $userId]);
            }
        }

        Auth::completeLoginForUserId($userId, true);
        header('Location: /', true, 302);
        exit;
    }

    oidc_fail('Unbekannte SSO-Aktion.');
} catch (Throwable $e) {
    error_log('[PureCloud OIDC] ' . $e->getMessage());
    oidc_fail('SSO-Anmeldung fehlgeschlagen. Bitte lokales Login nutzen.');
}
