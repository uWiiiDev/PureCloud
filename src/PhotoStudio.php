<?php
declare(strict_types=1);

namespace Cloud;

class PhotoStudio
{
    public const DEFAULT_URL = '/photowerkstatt/';

    public static function isEnabled(): bool
    {
        return Database::getSetting('photo_studio_enabled', '1') === '1';
    }

    public static function getUrl(): string
    {
        $url = Database::getSetting('photo_studio_url', self::DEFAULT_URL);
        return !empty($url) ? rtrim($url, '/') . '/' : self::DEFAULT_URL;
    }

    public static function isSupportedFile(string $filename): bool
    {
        $ext = strtolower(pathinfo($filename, PATHINFO_EXTENSION));
        return in_array($ext, [
            'jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'svg', 'tiff', 'tif', 'avif', 'heic', 'heif',
            'cr2', 'cr3', 'nef', 'arw', 'dng', 'raf', 'orf', 'rw2', 'pef'
        ], true);
    }

    public static function getAppBaseUrl(): string
    {
        if (isset($_SERVER['HTTP_X_FORWARDED_PROTO'])) {
            $scheme = $_SERVER['HTTP_X_FORWARDED_PROTO'];
        } elseif (isset($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') {
            $scheme = 'https';
        } else {
            $scheme = 'http';
        }
        $host = $_SERVER['HTTP_HOST'] ?? 'localhost';
        return rtrim($scheme . '://' . $host, '/');
    }

    public static function getSecret(): string
    {
        $secret = Database::getSetting('app_jwt_secret');
        if (!$secret || trim($secret) === '') {
            $secret = Database::getSetting('onlyoffice_jwt_secret', 'purecloud_secret_' . hash('sha256', __DIR__));
        }
        return (string)$secret;
    }

    public static function createToken(array $payload, int $ttl = 7200): string
    {
        $payload['exp'] = time() + $ttl;
        $secret = self::getSecret();

        $json = (string)json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        $b64 = self::base64UrlEncode($json);
        $sig = hash_hmac('sha256', $b64, $secret, true);
        return $b64 . '.' . self::base64UrlEncode($sig);
    }

    public static function verifyToken(string $token): ?array
    {
        $parts = explode('.', $token);
        if (count($parts) !== 2) {
            return null;
        }
        [$b64, $b64Sig] = $parts;
        $secret = self::getSecret();
        $expectedSig = hash_hmac('sha256', $b64, $secret, true);
        if (!hash_equals($expectedSig, self::base64UrlDecode($b64Sig))) {
            return null;
        }
        $payload = json_decode(self::base64UrlDecode($b64), true);
        if (!is_array($payload) || !isset($payload['exp']) || $payload['exp'] < time()) {
            return null;
        }
        return $payload;
    }

    public static function buildHandoffUrl(int $userId, string $username, string $displayName, array $file, bool $canWrite): string
    {
        $fileId = (int)$file['id'];
        $fileName = (string)$file['name'];

        $token = self::createToken([
            'action'       => 'photo_studio_handoff',
            'file_id'      => $fileId,
            'file_name'    => $fileName,
            'user_id'      => $userId,
            'username'     => $username,
            'display_name' => $displayName,
            'can_write'    => $canWrite,
        ]);

        $studioUrl = self::getUrl();
        $separator = (strpos($studioUrl, '?') === false) ? '?' : '&';
        return $studioUrl . $separator . 'cloud_token=' . urlencode($token);
    }

    private static function base64UrlEncode(string $data): string
    {
        return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
    }

    private static function base64UrlDecode(string $data): string
    {
        return (string)base64_decode(strtr($data, '-_', '+/'));
    }
}
