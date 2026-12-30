/**
 * TabManagerClient
 *
 * Assigns each browser tab a unique UUID and sends it to the PHP backend
 * via the X-TabManager-TabId request header on every AJAX call, enabling
 * per-tab session isolation. A shared cookie (TABMANAGER_TABID) is set as
 * a non-AJAX fallback only — the header is the primary mechanism.
 *
 * Composer copies this file to the consumer project root automatically.
 * Serve it from there or move it to your assets directory:
 * <script src="/seba1rx_tabmanagerclient.js"></script>
 */
const TabManagerClient = {
    /**
     * Tab Uuid
     * Tool to set an id to each tab.
     * This per-tab UUID mechanism lets you isolate session data and
     * prevents state bleed between tabs.
     *
     * Usage:
     * to assign the id to the tab just do:
     * * TabManagerClient.tab.assignTabUuid();
     *
     * if you ever need to get the id just do:
     * * TabManagerClient.tab.id;
     *
     * In your php backend you will be able to get this id on each request as:
     * * $_COOKIE['TABMANAGER_TABID']
     */
    tab: {
        /**
         * Tab unique identifier
         * @type {string|null}
         */
        id: null,

        /**
         * BroadcastChannel used to detect duplicate tabs and respond to ownership queries.
         * @type {BroadcastChannel|null}
         */
        _ownershipChannel: null,

        /**
         * Generates a UUID v4-like identifier
         * @returns {string}
         */
        generateUuid: () => {
            return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
                const r = Math.random() * 16 | 0;
                const v = c === 'x' ? r : (r & 0x3 | 0x8);
                return v.toString(16);
            });
        },

        /**
         * Reads or generates a candidate UUID from sessionStorage.
         * Does NOT confirm uniqueness — call resolveUniqueId() for that.
         */
        assignTabUuid: () => {
            let uid = window.sessionStorage.getItem('unique-tab-id');

            // Only generate a new UUID when sessionStorage has none.
            // window.name is NOT used as a condition: it can be empty after a
            // browser crash-restore or in certain privacy modes even when
            // sessionStorage still holds the correct UUID, which would cause
            // a spurious new UUID to be generated on reload.
            if (!uid) {
                uid = TabManagerClient.tab.generateUuid();
                window.sessionStorage.setItem('unique-tab-id', uid);
            }

            TabManagerClient.tab.id = uid;
            window.name = uid;
        },

        /**
         * Checks via BroadcastChannel whether another tab already owns candidateId.
         * If so, returns a fresh UUID. Otherwise returns candidateId unchanged.
         *
         * Handles duplicate tabs: when a tab is duplicated the browser copies
         * sessionStorage, so both tabs would share the same UUID. The original tab
         * is already running its ownership listener and will respond to the query,
         * causing the duplicate to generate a new UUID.
         *
         * Limitation: if the original tab is frozen (suspended by the browser after
         * prolonged inactivity) its JS is paused and cannot respond. In that case
         * the duplicate keeps the UUID. The heartbeat mechanism reduces the window
         * for this scenario by keeping last_active fresh on the server while the
         * original tab is visible.
         *
         * @param {string} candidateId
         * @returns {Promise<string>}
         */
        resolveUniqueId: (candidateId) => {
            return new Promise((resolve) => {
                if (!window.BroadcastChannel) {
                    resolve(candidateId);
                    return;
                }

                const channel = new BroadcastChannel('tabmanager-ownership');
                let claimed = false;

                channel.onmessage = (event) => {
                    const { type, tabId } = event.data ?? {};
                    if (type === 'ownership-ack' && tabId === candidateId) {
                        claimed = true;
                    }
                };

                channel.postMessage({ type: 'ownership-query', tabId: candidateId });

                setTimeout(() => {
                    channel.close();
                    if (claimed) {
                        resolve(TabManagerClient.tab.generateUuid());
                    } else {
                        resolve(candidateId);
                    }
                }, 80);
            });
        },

        /**
         * Opens a persistent BroadcastChannel that responds to ownership queries
         * from other tabs. Must be called after the tab's UUID is confirmed.
         */
        startOwnershipListener: () => {
            if (!window.BroadcastChannel) return;

            if (TabManagerClient.tab._ownershipChannel) {
                TabManagerClient.tab._ownershipChannel.close();
            }

            TabManagerClient.tab._ownershipChannel = new BroadcastChannel('tabmanager-ownership');
            TabManagerClient.tab._ownershipChannel.onmessage = (event) => {
                const { type, tabId } = event.data ?? {};
                if (type === 'ownership-query' && tabId === TabManagerClient.tab.id) {
                    TabManagerClient.tab._ownershipChannel.postMessage({
                        type: 'ownership-ack',
                        tabId: TabManagerClient.tab.id,
                    });
                }
            };
        },
    },

    /**
     * Periodic heartbeat that keeps last_active fresh on the server.
     *
     * Runs only while the tab is visible (Page Visibility API). Stops
     * automatically when the browser freezes or hides the tab, and resumes
     * with an immediate beat when the tab becomes visible again.
     *
     * The backend endpoint is configured via window.TABMANAGER_HEARTBEAT_URL
     * (useful for setups where /tabmanager/* routes are unavailable, e.g.
     * php -S without a router). Falls back to /tabmanager/heartbeat.
     *
     * Interval defaults to 30 s and can be overridden via
     * window.TABMANAGER_HEARTBEAT_INTERVAL (milliseconds).
     */
    heartbeat: {
        _timer: null,

        get url() {
            return window.TABMANAGER_HEARTBEAT_URL ?? '/tabmanager/heartbeat';
        },

        get intervalMs() {
            return window.TABMANAGER_HEARTBEAT_INTERVAL ?? 30000;
        },

        send: async () => {
            try {
                await fetch(TabManagerClient.heartbeat.url, {
                    method: 'POST',
                    headers: TabManagerClient.getHeaders(),
                });
            } catch (e) {
                if (window.TABMANAGER_DEBUG) {
                    console.warn('[TabManagerClient] Heartbeat failed:', e);
                }
            }
        },

        start: () => {
            if (TabManagerClient.heartbeat._timer) return;
            TabManagerClient.heartbeat._timer = setInterval(
                TabManagerClient.heartbeat.send,
                TabManagerClient.heartbeat.intervalMs
            );
        },

        stop: () => {
            if (TabManagerClient.heartbeat._timer) {
                clearInterval(TabManagerClient.heartbeat._timer);
                TabManagerClient.heartbeat._timer = null;
            }
        },
    },

    /**
     * Cookie utilities
     */
    cookie: {
        /**
         * Sets a cookie.
         * @param {string} name
         * @param {string} value
         * @param {number} days Expiration in days (optional)
         */
        set: (name, value, days = 1) => {
            const expires = new Date();
            expires.setTime(expires.getTime() + (days * 24 * 60 * 60 * 1000));
            document.cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)}; expires=${expires.toUTCString()}; path=/; SameSite=Lax`;
        },

        /**
         * Reads a cookie value by name.
         * @param {string} name
         * @returns {string|null}
         */
        get: (name) => {
            const match = document.cookie.match(new RegExp('(^| )' + encodeURIComponent(name) + '=([^;]+)'));
            return match ? decodeURIComponent(match[2]) : null;
        }
    },

    /**
     * Returns headers that identify the current tab.
     * Include these in every fetch/XHR call so the PHP backend can isolate
     * session data per tab regardless of the shared cookie value.
     *
     * Usage:
     *   fetch('/my-endpoint', {
     *       method: 'POST',
     *       headers: { 'Content-Type': 'application/json', ...TabManagerClient.getHeaders() },
     *       body: JSON.stringify(payload),
     *   });
     *
     * @returns {Object}
     */
    getHeaders: () => ({
        'X-TabManager-TabId': TabManagerClient.tab.id,
    }),

    notifyTabClosed: () => {
        try {
            const url = window.TABMANAGER_TAB_CLOSE_URL ?? '/tabmanager/tab-close';
            const data = { tab_id: TabManagerClient.tab.id };
            navigator.sendBeacon(url, JSON.stringify(data));
        } catch (e) {
            console.warn('[TabManagerClient] Could not send tab close event:', e);
        }
    },

    notifyNewTab: () => {
        try {
            const url = window.TABMANAGER_NEW_TAB_URL ?? '/tabmanager/new-tab';
            const data = { tab_id: TabManagerClient.tab.id };
            navigator.sendBeacon(url, JSON.stringify(data));
        } catch (e) {
            console.warn('[TabManagerClient] Could not send new tab event:', e);
        }
    },

    /**
     * Checks whether the current tab is still indexed in the PHP session.
     *
     * Called on visibilitychange to visible, before resuming the heartbeat.
     * If the tab no longer exists (e.g. cleaned up by cleanupInactiveTabs()
     * while the tab was suspended), dispatches 'tabmanager:session-lost' on
     * document so the consuming app can warn the user.
     *
     * Fails open (returns true) on network error to avoid false positives.
     *
     * The backend endpoint is configurable via window.TABMANAGER_TAB_STATUS_URL
     * (useful for php -S setups without a router).
     */
    tabStatus: {
        get url() {
            return window.TABMANAGER_TAB_STATUS_URL ?? '/tabmanager/tab-status';
        },

        /**
         * Asks the server whether this tab is still indexed. When it is not,
         * calls TabManagerClient.sessionLost() (stops the heartbeat and
         * dispatches 'tabmanager:session-lost'), so every detection path ends
         * in the same place.
         *
         * Only one request runs at a time: concurrent callers (e.g. 'resume'
         * followed by 'visibilitychange' on a frozen tab) share its promise.
         *
         * @returns {Promise<boolean>} true if indexed, false if not found
         */
        check: () => {
            const status = TabManagerClient.tabStatus;
            if (!status._inflight) {
                status._inflight = status._request().finally(() => {
                    status._inflight = null;
                });
            }
            return status._inflight;
        },

        /**
         * Promise of the check in flight, shared by concurrent check() calls.
         * @type {Promise<boolean>|null}
         */
        _inflight: null,

        /**
         * Performs one tab-status request (see check()).
         *
         * Gives up after window.TABMANAGER_STATUS_TIMEOUT ms (10000 by default): a timeout counts
         * as an error.
         *
         * @returns {Promise<boolean>} true if indexed or on error, false if not found
         */
        _request: async () => {
            let indexed;
            try {
                // a hung request would hold every shared check() (and the fallback heartbeat)
                const ms = window.TABMANAGER_STATUS_TIMEOUT ?? 10000;
                const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
                    ? AbortSignal.timeout(ms)
                    : undefined;
                const response = await fetch(TabManagerClient.tabStatus.url, {
                    method: 'GET',
                    headers: TabManagerClient.getHeaders(),
                    signal,
                });
                if (!response.ok) return true;
                const data = await response.json();
                indexed = data.indexed === true;
            } catch (e) {
                if (window.TABMANAGER_DEBUG) {
                    console.warn('[TabManagerClient] Tab status check failed:', e);
                }
                return true;
            }

            if (indexed) {
                TabManagerClient._lost = false;
            } else {
                TabManagerClient.sessionLost();
            }
            return indexed;
        },
    },

    /**
     * True once the server reported that this tab lost its session data.
     * Keeps the heartbeat from restarting (a beat would re-create the tab
     * empty through touchTab()). Cleared when tabStatus.check() finds the
     * tab indexed again.
     * @type {boolean}
     */
    _lost: false,

    /**
     * Declares that this tab lost its server-side session data: stops the
     * heartbeat and dispatches 'tabmanager:session-lost' on document with
     * detail { tabId }. Called by tabStatus.check() and by push channels
     * (e.g. a websocket message) that learn about the loss first.
     *
     * The event is dispatched once per loss: further calls only keep the
     * heartbeat stopped, until tabStatus.check() finds the tab indexed again.
     *
     * @returns {void}
     */
    sessionLost: () => {
        TabManagerClient.heartbeat.stop();
        if (TabManagerClient._lost) return;
        TabManagerClient._lost = true;
        document.dispatchEvent(new CustomEvent('tabmanager:session-lost', {
            detail: { tabId: TabManagerClient.tab.id },
        }));
    },

    /**
     * Optional liveness source (e.g. a websocket connection) that tells the
     * server this tab is alive without the HTTP heartbeat.
     */
    liveness: {
        /**
         * Source passed to useLiveness(), or null.
         * @type {EventTarget|null}
         */
        source: null,

        /**
         * True between the source's 'connected' and its next
         * 'disconnected' / 'unavailable'. While true the heartbeat stays off.
         * @type {boolean}
         */
        connected: false,

        /**
         * Listeners attached to the current source, kept to detach them.
         * @type {Object<string, Function>|null}
         */
        _handlers: null,
    },

    /**
     * Whether the HTTP heartbeat should run right now: the tab is visible,
     * has an id, has not lost its session and no liveness source is connected.
     *
     * @returns {boolean}
     */
    _heartbeatWanted: () => {
        return document.visibilityState === 'visible'
            && !!TabManagerClient.tab.id
            && !TabManagerClient._lost
            && !TabManagerClient.liveness.connected;
    },

    /**
     * Uses an EventTarget as liveness source. It must emit:
     * - 'connected' (detail.reconnected: boolean): the heartbeat stops; on a
     *   reconnection tabStatus.check() runs, since the tab may have lost its
     *   data while disconnected.
     * - 'disconnected' / 'unavailable': when the tab is visible,
     *   tabStatus.check() runs and, if the tab is still indexed, the
     *   heartbeat resumes as fallback.
     * - 'available': ignored; the following 'connected' does the work.
     *
     * Calling it again replaces the previous source; null detaches it and
     * restores the plain heartbeat behavior.
     *
     * @param {EventTarget|null} source
     * @returns {void}
     */
    useLiveness: (source) => {
        const liveness = TabManagerClient.liveness;

        if (liveness.source && liveness._handlers) {
            for (const [type, handler] of Object.entries(liveness._handlers)) {
                liveness.source.removeEventListener(type, handler);
            }
        }
        liveness.source = null;
        liveness._handlers = null;
        liveness.connected = false;

        // The old source may have been connected (heartbeat off): until the
        // new one reports 'connected', the heartbeat covers the tab.
        if (TabManagerClient._heartbeatWanted()) TabManagerClient.heartbeat.start();
        if (!source) return;

        // Check first: a tab removed while connected would otherwise be
        // re-created empty by the next beat (touchTab()) and never see
        // 'tabmanager:session-lost'.
        const fallback = async () => {
            liveness.connected = false;
            if (!TabManagerClient._heartbeatWanted()) return;
            const indexed = await TabManagerClient.tabStatus.check();
            if (indexed && TabManagerClient._heartbeatWanted()) TabManagerClient.heartbeat.start();
        };

        liveness._handlers = {
            connected: (event) => {
                liveness.connected = true;
                TabManagerClient.heartbeat.stop();
                if (event?.detail?.reconnected === true) {
                    TabManagerClient.tabStatus.check();
                }
            },
            disconnected: fallback,
            unavailable: fallback,
        };

        for (const [type, handler] of Object.entries(liveness._handlers)) {
            source.addEventListener(type, handler);
        }
        liveness.source = source;
    },

    /**
     * Initializes the tab manager client:
     * - Assigns tab UUID (resolving duplicates via BroadcastChannel)
     * - Sets the identifying cookie
     * - Registers ownership listener so future duplicate tabs can detect this one
     * - Starts the heartbeat while the tab is visible
     *
     * Runs once: later calls (e.g. an app that called it by hand for a script loaded late)
     * return the same promise. A second run would answer its own BroadcastChannel probe,
     * take itself for a duplicate and switch to a new tab id.
     *
     * @returns {Promise<void>}
     */
    init: () => {
        TabManagerClient._initPromise ??= TabManagerClient._init();
        return TabManagerClient._initPromise;
    },

    /** @type {Promise<void>|null} The run of init(), shared by every call. */
    _initPromise: null,

    /**
     * The body of init() (see init()).
     *
     * @returns {Promise<void>}
     */
    _init: async () => {
        // Get or generate a candidate UUID from sessionStorage
        TabManagerClient.tab.assignTabUuid();
        const candidateId = TabManagerClient.tab.id;

        // Verify uniqueness: if another tab already owns this UUID (e.g. we are a
        // duplicate tab whose sessionStorage was copied from the original) a new
        // UUID is returned so each tab stays isolated.
        const confirmedId = await TabManagerClient.tab.resolveUniqueId(candidateId);

        if (confirmedId !== candidateId) {
            TabManagerClient.tab.id = confirmedId;
            window.sessionStorage.setItem('unique-tab-id', confirmedId);
            window.name = confirmedId;
        }

        // Start responding to ownership queries from future duplicate tabs
        TabManagerClient.tab.startOwnershipListener();

        const tabId = TabManagerClient.tab.id;
        const cookieName = 'TABMANAGER_TABID';
        const currentCookie = TabManagerClient.cookie.get(cookieName);

        if (currentCookie !== tabId) {
            TabManagerClient.cookie.set(cookieName, tabId);
        }

        // Notify backend to index the tab
        TabManagerClient.notifyNewTab();

        // Notify backend softly when tab is closing
        window.addEventListener('beforeunload', () => {
            TabManagerClient.heartbeat.stop();
            TabManagerClient.notifyTabClosed();
        });

        // Heartbeat: run only while the tab is visible.
        // On visibilitychange to visible (tab unfreeze or user switching back):
        // send an immediate beat then resume the interval.
        // A connected liveness source (useLiveness) replaces the heartbeat.
        if (document.visibilityState === 'visible' && !TabManagerClient.liveness.connected) {
            TabManagerClient.heartbeat.start();
        }

        // On visibility restore, verify the tab still exists before resuming
        // the heartbeat. If it was cleaned up server-side while suspended,
        // check() calls sessionLost(), which dispatches 'tabmanager:session-lost'.
        document.addEventListener('visibilitychange', async () => {
            if (document.visibilityState === 'visible') {
                const indexed = await TabManagerClient.tabStatus.check();
                if (!indexed || TabManagerClient.liveness.connected) return;
                TabManagerClient.heartbeat.send();
                TabManagerClient.heartbeat.start();
            } else {
                TabManagerClient.heartbeat.stop();
            }
        });

        // Page Lifecycle: a frozen tab may come back without a
        // visibilitychange, so re-check its session on 'resume'.
        document.addEventListener('resume', () => {
            TabManagerClient.tabStatus.check();
        });

        if (window.TABMANAGER_DEBUG) {
            console.log(
                '[TabManagerClient] Tab UUID:', tabId,
                candidateId !== confirmedId ? '(reassigned — duplicate tab detected)' : ''
            );
        }
    },

    /**
     * Promise that resolves once init() has completed.
     * Await this before reading TabManagerClient.tab.id in consumer scripts.
     *
     * Example:
     *   await TabManagerClient.ready;
     *   const headers = TabManagerClient.getHeaders();
     *
     * @type {Promise<void>}
     */
    ready: null,
};

// Run automatically once the DOM is ready and expose the completion promise.
// A script inserted after DOMContentLoaded (e.g. by an SPA) would never see that
// event: it waits for `load` instead, or starts right away once the page has loaded.
// Scripts with defer or type=module still start on DOMContentLoaded, as before.
TabManagerClient.ready = new Promise((resolve) => {
    const start = async () => {
        await TabManagerClient.init();
        resolve();
    };
    if (document.readyState === 'complete') {
        start();
    } else {
        // whichever comes first; init() runs once
        document.addEventListener('DOMContentLoaded', start, { once: true });
        window.addEventListener('load', start, { once: true });
    }
});
