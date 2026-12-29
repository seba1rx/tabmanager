<?php

declare(strict_types=1);

namespace Seba1rx\TabManager\Contracts;

/**
 * Server-side source of truth about whether browser tabs are still alive.
 *
 * TabManager infers tab liveness from a JavaScript heartbeat and from
 * `beforeunload`, both of which stop or misfire when the browser hides,
 * freezes, discards or reloads a tab. A presence source (for example a
 * websocket server that renews each connection from the server side) knows
 * better. When one is configured with TabManager::setPresence(),
 * cleanupInactiveTabs() consults it before deleting a tab.
 *
 * Implementations must be cheap to call once per cleanup: lastSeen() receives
 * every tab id of the session in a single call.
 */
interface TabPresenceInterface
{
    /**
     * Returns the last time each known tab proved it was alive.
     *
     * Tabs the source knows nothing about must be omitted from the result
     * (TabManager then applies its own rule to them).
     *
     * @param list<string> $tabIds Tab UUIDs currently indexed in the session.
     * @return array<string, int> Map of tab UUID to Unix timestamp of the last proof of life.
     */
    public function lastSeen(array $tabIds): array;

    /**
     * Returns whether the source can currently vouch for anything.
     *
     * Return false when the source cannot be trusted right now (server down,
     * no recent renewals): TabManager then ignores it and applies its own rule.
     *
     * @return bool
     */
    public function isReliable(): bool;
}
