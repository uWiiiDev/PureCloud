<?php
declare(strict_types=1);

namespace Cloud;

use PDO;
use RuntimeException;

class LdapAuth
{
    public static function isAvailable(): bool
    {
        return extension_loaded('ldap');
    }

    public static function isEnabled(): bool
    {
        if (!self::isAvailable()) {
            return false;
        }
        return (string)Database::getSetting('ldap_enabled', '0') === '1';
    }

    public static function getConfig(): array
    {
        $settings = Database::getSettings();
        return [
            'enabled'           => ($settings['ldap_enabled'] ?? '0') === '1',
            'host'              => trim((string)($settings['ldap_host'] ?? '')),
            'port'              => (int)($settings['ldap_port'] ?? 389),
            'encryption'        => strtolower(trim((string)($settings['ldap_encryption'] ?? 'none'))), // 'none', 'tls', 'ssl'
            'bind_dn'           => trim((string)($settings['ldap_bind_dn'] ?? '')),
            'bind_password'     => (string)($settings['ldap_bind_password'] ?? ''),
            'base_dn'           => trim((string)($settings['ldap_base_dn'] ?? '')),
            'user_filter'       => trim((string)($settings['ldap_user_filter'] ?? '(&(objectClass=inetOrgPerson)(uid=%s))')),
            'username_attr'     => trim((string)($settings['ldap_username_attr'] ?? 'uid')),
            'display_name_attr' => trim((string)($settings['ldap_display_name_attr'] ?? 'cn')),
            'email_attr'        => trim((string)($settings['ldap_email_attr'] ?? 'mail')),
            'sync_groups'       => ($settings['ldap_sync_groups'] ?? '1') === '1',
            'group_base_dn'     => trim((string)($settings['ldap_group_base_dn'] ?? '')),
            'group_attr'        => trim((string)($settings['ldap_group_attr'] ?? 'memberOf')),
            'admin_group'       => trim((string)($settings['ldap_admin_group'] ?? '')),
            'default_quota_mb'  => max(0, (int)($settings['ldap_default_quota_mb'] ?? 5120)),
        ];
    }

    /**
     * Connect to LDAP server with given or stored configuration.
     *
     * @param array|null $cfg
     * @return \LDAP\Connection|resource
     */
    public static function connect(?array $cfg = null)
    {
        if (!self::isAvailable()) {
            throw new RuntimeException('PHP-Erweiterung "ldap" ist auf diesem Server nicht installiert.');
        }

        $cfg = $cfg ?? self::getConfig();
        $host = $cfg['host'];
        $port = (int)$cfg['port'];
        $enc  = $cfg['encryption'];

        if ($host === '') {
            throw new RuntimeException('LDAP-Host ist nicht konfiguriert.');
        }

        // Handle ldaps:// prefix or SSL encryption
        if ($enc === 'ssl' && !str_starts_with($host, 'ldaps://') && !str_starts_with($host, 'ldap://')) {
            $uri = 'ldaps://' . $host . ':' . ($port ?: 636);
        } elseif (!str_starts_with($host, 'ldaps://') && !str_starts_with($host, 'ldap://')) {
            $uri = 'ldap://' . $host . ':' . ($port ?: 389);
        } else {
            $uri = $host;
        }

        $conn = @ldap_connect($uri);
        if (!$conn) {
            throw new RuntimeException("Verbindung zum LDAP-Server ({$uri}) konnte nicht initialisiert werden.");
        }

        // Standard options for modern LDAP / Active Directory
        @ldap_set_option($conn, LDAP_OPT_PROTOCOL_VERSION, 3);
        @ldap_set_option($conn, LDAP_OPT_REFERRALS, 0);
        @ldap_set_option($conn, LDAP_OPT_NETWORK_TIMEOUT, 5);

        // StartTLS if configured
        if ($enc === 'tls') {
            if (!@ldap_start_tls($conn)) {
                $err = ldap_error($conn);
                throw new RuntimeException("StartTLS-Handshake fehlgeschlagen: {$err}");
            }
        }

        return $conn;
    }

    /**
     * Authenticate and bind with service account credentials.
     *
     * @param \LDAP\Connection|resource $conn
     * @param array $cfg
     */
    public static function bindServiceAccount($conn, array $cfg): void
    {
        $bindDn = $cfg['bind_dn'];
        $bindPw = $cfg['bind_password'];

        if ($bindDn !== '') {
            $bound = @ldap_bind($conn, $bindDn, $bindPw);
            if (!$bound) {
                $err = ldap_error($conn);
                throw new RuntimeException("Dienstkonto-Bind fehlgeschlagen (DN: {$bindDn}): {$err}");
            }
        } else {
            // Anonymous bind
            $bound = @ldap_bind($conn);
            if (!$bound) {
                $err = ldap_error($conn);
                throw new RuntimeException("Anonymer LDAP-Bind fehlgeschlagen: {$err}");
            }
        }
    }

    /**
     * Test connection and diagnostics without modifying state.
     */
    public static function testConnection(array $cfg): array
    {
        $startTime = microtime(true);
        $steps = [];

        if (!self::isAvailable()) {
            return [
                'ok'       => false,
                'message'  => 'PHP-Erweiterung "ldap" ist nicht installiert.',
                'steps'    => ['extension' => false],
            ];
        }
        $steps['extension'] = true;

        try {
            $conn = self::connect($cfg);
            $steps['connect'] = true;

            self::bindServiceAccount($conn, $cfg);
            $steps['bind'] = true;

            $baseDn = $cfg['base_dn'];
            $userCount = 0;
            $sampleUsers = [];

            if ($baseDn !== '') {
                // Search for first few users
                $filter = str_replace('%s', '*', $cfg['user_filter'] ?: '(&(objectClass=*)(uid=*))');
                $sr = @ldap_search($conn, $baseDn, $filter, [
                    $cfg['username_attr'] ?: 'uid',
                    $cfg['display_name_attr'] ?: 'cn',
                    $cfg['email_attr'] ?: 'mail'
                ], 0, 5, 5);

                if ($sr) {
                    $entries = @ldap_get_entries($conn, $sr);
                    if ($entries && isset($entries['count'])) {
                        $userCount = (int)$entries['count'];
                        for ($i = 0; $i < min(5, $userCount); $i++) {
                            $uAttr = strtolower($cfg['username_attr'] ?: 'uid');
                            $dAttr = strtolower($cfg['display_name_attr'] ?: 'cn');
                            $mAttr = strtolower($cfg['email_attr'] ?: 'mail');
                            $sampleUsers[] = [
                                'username'     => $entries[$i][$uAttr][0] ?? '?',
                                'display_name' => $entries[$i][$dAttr][0] ?? '',
                                'email'        => $entries[$i][$mAttr][0] ?? '',
                                'dn'           => $entries[$i]['dn'] ?? '',
                            ];
                        }
                    }
                }
                $steps['search'] = true;
            }

            $latency = (int)round((microtime(true) - $startTime) * 1000);

            return [
                'ok'          => true,
                'message'     => 'LDAP-Verbindung und Dienstkonto-Bindung erfolgreich!',
                'latency_ms'  => $latency,
                'steps'       => $steps,
                'found_users' => $userCount,
                'samples'     => $sampleUsers,
            ];
        } catch (\Throwable $e) {
            $latency = (int)round((microtime(true) - $startTime) * 1000);
            return [
                'ok'         => false,
                'message'    => $e->getMessage(),
                'latency_ms' => $latency,
                'steps'      => $steps,
            ];
        }
    }

    /**
     * Authenticate user credentials against LDAP.
     * Returns structured user data on success, null on failure.
     */
    public static function authenticate(string $username, string $password): ?array
    {
        $uTrim = trim($username);
        if ($uTrim === '' || $password === '' || !self::isEnabled()) {
            return null;
        }

        $cfg = self::getConfig();
        if ($cfg['host'] === '' || $cfg['base_dn'] === '') {
            return null;
        }

        try {
            $conn = self::connect($cfg);
            self::bindServiceAccount($conn, $cfg);

            // Sanitize username for LDAP filter
            $escapedUser = ldap_escape($uTrim, '', LDAP_ESCAPE_FILTER);
            $filter = str_replace('%s', $escapedUser, $cfg['user_filter']);

            $uAttr = strtolower($cfg['username_attr'] ?: 'uid');
            $dAttr = strtolower($cfg['display_name_attr'] ?: 'cn');
            $mAttr = strtolower($cfg['email_attr'] ?: 'mail');
            $gAttr = strtolower($cfg['group_attr'] ?: 'memberof');

            $sr = @ldap_search($conn, $cfg['base_dn'], $filter, [
                $uAttr, $dAttr, $mAttr, $gAttr, 'dn'
            ], 0, 1, 5);

            if (!$sr) {
                return null;
            }

            $entries = @ldap_get_entries($conn, $sr);
            if (!$entries || ($entries['count'] ?? 0) < 1) {
                return null;
            }

            $userEntry = $entries[0];
            $userDn = $userEntry['dn'] ?? null;
            if (!$userDn) {
                return null;
            }

            // Bind as the target user to verify password
            $userBound = @ldap_bind($conn, $userDn, $password);
            if (!$userBound) {
                return null;
            }

            // Extract user attributes
            $foundUsername = $userEntry[$uAttr][0] ?? $uTrim;
            $displayName   = $userEntry[$dAttr][0] ?? $foundUsername;
            $email         = $userEntry[$mAttr][0] ?? '';

            // Extract groups if enabled
            $groups = [];
            if ($cfg['sync_groups']) {
                $groups = self::resolveUserGroups($conn, $cfg, $userEntry, $userDn, $foundUsername);
            }

            return [
                'username'     => $foundUsername,
                'display_name' => $displayName,
                'email'        => $email,
                'dn'           => $userDn,
                'groups'       => $groups,
            ];
        } catch (\Throwable $e) {
            error_log('PureCloud LDAP Auth Error: ' . $e->getMessage());
            return null;
        }
    }

    /**
     * Resolves groups for the authenticated LDAP user.
     * Supports both direct attributes (e.g. memberOf) and reverse group searches.
     */
    private static function resolveUserGroups($conn, array $cfg, array $userEntry, string $userDn, string $username): array
    {
        $groups = [];
        $gAttr = strtolower($cfg['group_attr'] ?: 'memberof');

        // 1. Check direct attribute on user entry (standard for Active Directory)
        if (isset($userEntry[$gAttr]) && is_array($userEntry[$gAttr])) {
            $count = (int)($userEntry[$gAttr]['count'] ?? 0);
            for ($i = 0; $i < $count; $i++) {
                $raw = $userEntry[$gAttr][$i];
                // Extract CN from DN (e.g. "CN=Abteilung,OU=Gruppen,DC=firma,DC=local" -> "Abteilung")
                if (preg_match('/^CN=([^,]+)/i', $raw, $m)) {
                    $groups[] = trim($m[1]);
                } else {
                    $groups[] = trim($raw);
                }
            }
        }

        // 2. If no direct groups found or reverse lookup is possible (standard for OpenLDAP/Posix)
        $groupBase = $cfg['group_base_dn'] !== '' ? $cfg['group_base_dn'] : $cfg['base_dn'];
        if ($groupBase !== '') {
            $escDn = ldap_escape($userDn, '', LDAP_ESCAPE_FILTER);
            $escU  = ldap_escape($username, '', LDAP_ESCAPE_FILTER);
            // Search groupOfNames, groupOfUniqueNames, or posixGroup
            $filter = "(|(&(objectClass=groupOfNames)(member={$escDn}))(&(objectClass=groupOfUniqueNames)(uniqueMember={$escDn}))(&(objectClass=posixGroup)(memberUid={$escU})))";

            $sr = @ldap_search($conn, $groupBase, $filter, ['cn'], 0, 50, 5);
            if ($sr) {
                $entries = @ldap_get_entries($conn, $sr);
                if ($entries && isset($entries['count'])) {
                    for ($i = 0; $i < (int)$entries['count']; $i++) {
                        if (!empty($entries[$i]['cn'][0])) {
                            $groups[] = trim($entries[$i]['cn'][0]);
                        }
                    }
                }
            }
        }

        return array_values(array_unique(array_filter($groups)));
    }

    /**
     * Just-in-Time (JIT) provisioning: creates or updates the local user in SQLite.
     * Returns the user row from the database.
     */
    public static function syncOrProvisionUser(array $ldapUser): array
    {
        $pdo = Database::get();
        $username = trim($ldapUser['username']);
        $displayName = trim($ldapUser['display_name']) !== '' ? trim($ldapUser['display_name']) : $username;
        $email = trim($ldapUser['email']);
        $dn = $ldapUser['dn'] ?? null;
        $groups = $ldapUser['groups'] ?? [];

        // Check if user already exists in SQLite
        $stmt = $pdo->prepare('SELECT * FROM users WHERE username = :u LIMIT 1');
        $stmt->execute([':u' => $username]);
        $existing = $stmt->fetch();

        $cfg = self::getConfig();
        $quotaMb = $cfg['default_quota_mb'];
        $quotaBytes = $quotaMb > 0 ? ($quotaMb * 1048576) : 5368709120;

        // Check if user is member of the designated LDAP admin group
        $isAdminByGroup = false;
        if ($cfg['admin_group'] !== '') {
            $admG = strtolower($cfg['admin_group']);
            foreach ($groups as $g) {
                if (strtolower($g) === $admG) {
                    $isAdminByGroup = true;
                    break;
                }
            }
        }

        if (!$existing) {
            $initialRole = $isAdminByGroup ? 'admin' : 'user';
            // Random unguessable hash so the user cannot log in locally with password bypass
            $dummyHash = '$2y$10$' . bin2hex(random_bytes(26));
            $ins = $pdo->prepare("
                INSERT INTO users (username, display_name, email, password_hash, role, quota_bytes, is_active, auth_source, ldap_dn, created_at)
                VALUES (:u, :dn, :email, :pw, :role, :quota, 1, 'ldap', :ldn, datetime('now'))
            ");
            $ins->execute([
                ':u'     => $username,
                ':dn'    => $displayName,
                ':email' => $email,
                ':pw'    => $dummyHash,
                ':role'  => $initialRole,
                ':quota' => $quotaBytes,
                ':ldn'   => $dn,
            ]);

            $userId = (int)$pdo->lastInsertId();
            UserManager::createDefaultFolders($userId);

            AuditLogger::log(
                action: 'user.ldap.provisioned',
                details: "LDAP-Benutzer \"{$username}\" wurde automatisch angelegt (JIT, Rolle: {$initialRole}).",
                userId: $userId,
                username: $username,
                severity: AuditLogger::SEVERITY_INFO
            );
        } else {
            $userId = (int)$existing['id'];
            $targetRole = ($isAdminByGroup || $existing['role'] === 'admin') ? 'admin' : 'user';
            // Update display name, email, ldap_dn, role if changed
            $upd = $pdo->prepare("
                UPDATE users 
                SET display_name = :dn, email = :email, ldap_dn = :ldn, auth_source = 'ldap', role = :role, is_active = 1
                WHERE id = :id
            ");
            $upd->execute([
                ':dn'    => $displayName,
                ':email' => $email,
                ':ldn'   => $dn,
                ':role'  => $targetRole,
                ':id'    => $userId,
            ]);
        }

        // Synchronize group memberships if groups are provided
        if ($cfg['sync_groups'] && !empty($groups)) {
            self::syncUserGroups($userId, $groups);
        }

        // Return fresh user record
        $stmt = $pdo->prepare('
            SELECT *, (SELECT COUNT(*) FROM user_passkeys pk WHERE pk.user_id = users.id) AS passkey_count
            FROM users WHERE id = :id LIMIT 1
        ');
        $stmt->execute([':id' => $userId]);
        return $stmt->fetch();
    }

    /**
     * Synchronizes LDAP groups for a user into PureCloud groups.
     */
    private static function syncUserGroups(int $userId, array $groupNames): void
    {
        $pdo = Database::get();

        foreach ($groupNames as $rawName) {
            $gName = trim($rawName);
            if ($gName === '') {
                continue;
            }

            // Ensure group exists
            $stmt = $pdo->prepare('SELECT id FROM groups WHERE name = :n COLLATE NOCASE LIMIT 1');
            $stmt->execute([':n' => $gName]);
            $groupId = $stmt->fetchColumn();

            if (!$groupId) {
                $insG = $pdo->prepare("INSERT INTO groups (name, created_at) VALUES (:n, datetime('now'))");
                $insG->execute([':n' => $gName]);
                $groupId = (int)$pdo->lastInsertId();
            } else {
                $groupId = (int)$groupId;
            }

            // Add user to group
            $pdo->prepare('INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (:gid, :uid)')
                ->execute([':gid' => $groupId, ':uid' => $userId]);
        }
    }
}
