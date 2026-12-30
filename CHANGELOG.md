# Changelog

All notable changes to `seba1rx/tabmanager`. Earlier versions (1.0.0–1.2.0) are described by their git tags.

## 1.4.0 (2026-12-29)

No behavior changes for existing integrations: the bootstrap endpoints stay on by default.

### Added
- `bin/bootstrap.php` endpoints can be switched off: `define('TABMANAGER_ENDPOINTS', false)` before requiring
  `vendor/autoload.php`, or the environment variable `TABMANAGER_ENDPOINTS=off` (`0`, `false`). For apps with their own
  session (sessionadmin with a custom name, where the bootstrap would open a native session with the default name) or
  their own `/tabmanager/*` routes, which then serve the client URLs themselves. A later major version may make the
  endpoints opt-in.
- JS: `window.TABMANAGER_STATUS_TIMEOUT` (10000 ms by default). A tab-status request that does not answer in time is
  aborted and counts as an error (the tab is kept): a hung request no longer holds every shared `check()` and the
  fallback heartbeat.

### Fixed
- JS: a client script inserted after `DOMContentLoaded` (e.g. by an SPA) never ran `init()`, so the tab was not
  registered and `TabManagerClient.ready` never resolved. It now starts on `load`, or right away when the page has
  already loaded. Scripts with `defer` or `type="module"` still start on `DOMContentLoaded`.
- JS: `TabManagerClient.init()` runs once; later calls return the same promise. An app that called it by hand (e.g. as
  a workaround for the case above) no longer runs it twice, which made the tab take itself for a duplicate and switch
  to a new id.

## 1.3.0 (2026-12-29)

Optional server-side presence (e.g. a websocket server) so hidden, frozen or reloading tabs are not deleted by
`cleanupInactiveTabs()`, and the client learns about a lost session without waiting for a `visibilitychange`.
Apps that call neither `setPresence()` nor `useLiveness()` keep the 1.2.0 PHP behavior; the JS client changes in the
ways listed under "Changed".

### Added
- `Seba1rx\TabManager\Contracts\TabPresenceInterface` (`lastSeen(array $tabIds): array`, `isReliable(): bool`).
- `TabManager::setPresence(?TabPresenceInterface $presence)`. With a reliable source, `cleanupInactiveTabs($n)` removes
  a tab the source knows only when `max(last_active, lastSeen) < time() - $n`, ignoring `is_active`. Unknown tabs, an
  unreliable source or a source that throws fall back to the usual rule; `lastSeen()` is called once per cleanup.
- `TabManager::onTabsRemoved(callable $listener)`: receives the `list<string>` of tab ids removed by a cleanup.
  Exceptions from listeners are logged with `error_log()` and do not undo the cleanup.
- JS `TabManagerClient.useLiveness(source)`: with an `EventTarget` emitting `connected` / `disconnected` /
  `unavailable` / `available`, the HTTP heartbeat stops while connected, and `tabStatus.check()` runs on every
  reconnection. When the connection drops, the tab status is checked first and the heartbeat resumes as fallback only
  if the tab is still indexed (a beat would re-create a deleted tab empty).
- JS `TabManagerClient.sessionLost()`: stops the heartbeat and dispatches `tabmanager:session-lost` (for push channels).
- JS tests (`composer test-js`, Node built-ins only).

### Changed — check when upgrading
- `TabManagerClient.tabStatus.check()` now calls `sessionLost()` itself when the tab is not indexed: a manual call that
  returns `false` also dispatches `tabmanager:session-lost` and stops the heartbeat. Before, only the
  `visibilitychange` handler did that. Apps calling `check()` by hand and dispatching the event themselves will see it
  twice; remove their own dispatch.
- The client now also runs `tabStatus.check()` on the Page Lifecycle `resume` event, in every app (with or without
  `useLiveness()`). A frozen tab whose data was removed can therefore get `tabmanager:session-lost` on `resume`,
  possibly while it is still hidden (before the `visibilitychange`). Handlers that assume the tab is visible should
  defer their UI until it is.
- `tabmanager:session-lost` is dispatched once per loss. Before, it was dispatched again on every return to the tab
  while the tab stayed unindexed. It is dispatched again only after a check has found the tab indexed and it is lost
  again.
- Concurrent `tabStatus.check()` calls share one request and one result.

### Known limitation (without presence)
- On a reload, `beforeunload` marks the tab inactive until the next heartbeat; a cleanup in that window deletes the data
  of a tab that was only reloading. `beforeunload` is unchanged in this version; a presence source avoids the problem.
