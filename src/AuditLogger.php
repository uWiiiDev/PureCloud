<?php

namespace Cloud;

use PDO;
use Throwable;

class AuditLogger
{
    public const SEVERITY_INFO    = 'info';
    public const SEVERITY_WARNING = 'warning';
    public const SEVERITY_DANGER  = 'danger';

    /**
     * Records an audit event in the database.
     */
    public static function log(
        string $action,
        string $details = '',
        ?int $userId = null,
        ?string $username = null,
        string $severity = self::SEVERITY_INFO
    ): void {
        try {
            $pdo = Database::pdo();

            if ($userId === null || $username === null) {
                $cur = Auth::currentUser();
                if ($cur) {
                    $userId   = $userId ?? (int)$cur['id'];
                    $username = $username ?? (string)$cur['username'];
                } else {
                    $username = $username ?? 'System';
                }
            }

            $ip = self::getClientIp();
            $ua = mb_substr((string)($_SERVER['HTTP_USER_AGENT'] ?? ''), 0, 255);

            $stmt = $pdo->prepare('
                INSERT INTO audit_logs (timestamp, user_id, username, ip_address, user_agent, action, details, severity)
                VALUES (datetime(\'now\'), :uid, :uname, :ip, :ua, :action, :details, :sev)
            ');

            $stmt->execute([
                ':uid'     => $userId,
                ':uname'   => mb_substr($username, 0, 100),
                ':ip'      => mb_substr($ip, 0, 45),
                ':ua'      => $ua,
                ':action'  => mb_substr($action, 0, 80),
                ':details' => mb_substr($details, 0, 2000),
                ':sev'     => in_array($severity, [self::SEVERITY_INFO, self::SEVERITY_WARNING, self::SEVERITY_DANGER], true) ? $severity : self::SEVERITY_INFO,
            ]);
        } catch (Throwable $e) {
            // Audit logging should never break application runtime
            error_log('AuditLogger failed: ' . $e->getMessage());
        }
    }

    /**
     * Queries audit logs with pagination and filters.
     */
    public static function query(array $filters = [], int $limit = 50, int $offset = 0): array
    {
        $pdo = Database::pdo();

        $where = [];
        $params = [];

        if (!empty($filters['severity'])) {
            $where[] = 'severity = :sev';
            $params[':sev'] = $filters['severity'];
        }

        if (!empty($filters['action'])) {
            $where[] = 'action LIKE :act';
            $params[':act'] = '%' . $filters['action'] . '%';
        }

        if (!empty($filters['search'])) {
            $where[] = '(username LIKE :q OR details LIKE :q OR action LIKE :q OR ip_address LIKE :q)';
            $params[':q'] = '%' . $filters['search'] . '%';
        }

        $whereSql = $where ? 'WHERE ' . implode(' AND ', $where) : '';

        $countStmt = $pdo->prepare("SELECT COUNT(*) FROM audit_logs $whereSql");
        $countStmt->execute($params);
        $total = (int)$countStmt->fetchColumn();

        $limit  = max(1, min($limit, 200));
        $offset = max(0, $offset);

        $stmt = $pdo->prepare("
            SELECT id, timestamp, user_id, username, ip_address, user_agent, action, details, severity
            FROM audit_logs
            $whereSql
            ORDER BY id DESC
            LIMIT $limit OFFSET $offset
        ");
        $stmt->execute($params);
        $logs = $stmt->fetchAll(PDO::FETCH_ASSOC);

        return [
            'total'  => $total,
            'logs'   => $logs,
            'limit'  => $limit,
            'offset' => $offset,
        ];
    }

    /**
     * Streams all filtered audit logs as a downloadable CSV.
     */
    public static function exportCsv(array $filters = []): void
    {
        $pdo = Database::pdo();

        $where = [];
        $params = [];

        if (!empty($filters['severity'])) {
            $where[] = 'severity = :sev';
            $params[':sev'] = $filters['severity'];
        }

        if (!empty($filters['search'])) {
            $where[] = '(username LIKE :q OR details LIKE :q OR action LIKE :q OR ip_address LIKE :q)';
            $params[':q'] = '%' . $filters['search'] . '%';
        }

        $whereSql = $where ? 'WHERE ' . implode(' AND ', $where) : '';

        $stmt = $pdo->prepare("
            SELECT timestamp, username, ip_address, action, severity, details
            FROM audit_logs
            $whereSql
            ORDER BY id DESC
            LIMIT 5000
        ");
        $stmt->execute($params);

        $filename = 'purecloud-audit-log-' . date('Y-m-d_His') . '.csv';

        header('Content-Type: text/csv; charset=utf-8');
        header('Content-Disposition: attachment; filename="' . $filename . '"');
        header('Cache-Control: no-cache, no-store, must-revalidate');

        $out = fopen('php://output', 'w');
        // UTF-8 BOM for Microsoft Excel compatibility
        fwrite($out, "\xEF\xBB\xBF");

        fputcsv($out, ['Zeitpunkt (UTC)', 'Benutzer', 'IP-Adresse', 'Aktion', 'Schweregrad', 'Details'], ';');

        while ($row = $stmt->fetch(PDO::FETCH_ASSOC)) {
            fputcsv($out, [
                $row['timestamp'],
                $row['username'],
                $row['ip_address'],
                $row['action'],
                strtoupper($row['severity']),
                $row['details'],
            ], ';');
        }

        fclose($out);
        exit;
    }

    /**
     * Resolves the real client IP address.
     */
    public static function getClientIp(): string
    {
        if (!empty($_SERVER['HTTP_CF_CONNECTING_IP'])) {
            return (string)$_SERVER['HTTP_CF_CONNECTING_IP'];
        }
        if (!empty($_SERVER['HTTP_X_FORWARDED_FOR'])) {
            $ips = explode(',', (string)$_SERVER['HTTP_X_FORWARDED_FOR']);
            $first = trim($ips[0]);
            if (filter_var($first, FILTER_VALIDATE_IP)) {
                return $first;
            }
        }
        return (string)($_SERVER['REMOTE_ADDR'] ?? '127.0.0.1');
    }
}
