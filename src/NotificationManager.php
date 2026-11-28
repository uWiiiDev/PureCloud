<?php

namespace Cloud;

use PDO;
use Throwable;

class NotificationManager
{
    /**
     * Creates a new notification for a specific user.
     */
    public static function notify(
        int $userId,
        string $title,
        string $message,
        string $type = 'share_upload',
        ?string $link = null
    ): bool {
        try {
            $pdo = Database::pdo();
            $stmt = $pdo->prepare('
                INSERT INTO notifications (user_id, title, message, type, link, is_read, created_at)
                VALUES (:uid, :title, :msg, :type, :link, 0, datetime(\'now\'))
            ');
            return $stmt->execute([
                ':uid'   => $userId,
                ':title' => mb_substr($title, 0, 150),
                ':msg'   => mb_substr($message, 0, 1000),
                ':type'  => mb_substr($type, 0, 50),
                ':link'  => $link !== null ? mb_substr($link, 0, 255) : null,
            ]);
        } catch (Throwable $e) {
            error_log('NotificationManager::notify failed: ' . $e->getMessage());
            return false;
        }
    }

    /**
     * Gets total unread notification count for user.
     */
    public static function getUnreadCount(int $userId): int
    {
        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT COUNT(*) FROM notifications WHERE user_id = :uid AND is_read = 0');
        $stmt->execute([':uid' => $userId]);
        return (int)$stmt->fetchColumn();
    }

    /**
     * Gets recent notifications for user.
     */
    public static function getRecent(int $userId, int $limit = 20): array
    {
        $pdo = Database::pdo();
        $limit = max(1, min($limit, 50));
        $stmt = $pdo->prepare('
            SELECT id, title, message, type, link, is_read, created_at
            FROM notifications
            WHERE user_id = :uid
            ORDER BY id DESC
            LIMIT :lim
        ');
        $stmt->bindValue(':uid', $userId, PDO::PARAM_INT);
        $stmt->bindValue(':lim', $limit, PDO::PARAM_INT);
        $stmt->execute();
        return $stmt->fetchAll(PDO::FETCH_ASSOC);
    }

    /**
     * Marks a specific notification or all notifications as read.
     */
    public static function markAsRead(int $userId, ?int $notificationId = null): bool
    {
        $pdo = Database::pdo();
        if ($notificationId !== null) {
            $stmt = $pdo->prepare('UPDATE notifications SET is_read = 1 WHERE id = :nid AND user_id = :uid');
            return $stmt->execute([':nid' => $notificationId, ':uid' => $userId]);
        }
        $stmt = $pdo->prepare('UPDATE notifications SET is_read = 1 WHERE user_id = :uid');
        return $stmt->execute([':uid' => $userId]);
    }

    /**
     * Deletes a notification.
     */
    public static function delete(int $userId, int $notificationId): bool
    {
        $pdo = Database::pdo();
        $stmt = $pdo->prepare('DELETE FROM notifications WHERE id = :nid AND user_id = :uid');
        return $stmt->execute([':nid' => $notificationId, ':uid' => $userId]);
    }
}
