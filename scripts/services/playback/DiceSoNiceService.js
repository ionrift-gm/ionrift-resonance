const MAX_ACTIVE_ROLL_AGE_MS = 8000;
const RECENT_COMPLETE_WINDOW_MS = 350;
const DEFAULT_SAFETY_TIMEOUT_MS = 6000;
const DEFAULT_PROBE_WINDOW_MS = 50;
const MIN_MEASURED_DURATION_MS = 100;
const MAX_MEASURED_DURATION_MS = 10000;

const _activeRollIds = new Set();
const _rollStartTimes = new Map();
let _boundHooksRef = null;
let _lastRollStartedAt = 0;
let _lastRollCompletedAt = 0;
let _lastRollDurationMs = null;

const _nowMs = () => (typeof performance?.now === "function" ? performance.now() : Date.now());

function _normalizeRollKey(messageId) {
    if (messageId === null || messageId === undefined || messageId === "") return "__default__";
    return String(messageId);
}

function _pruneStaleActiveRolls(now) {
    for (const [key, startedAt] of _rollStartTimes.entries()) {
        if (now - startedAt > MAX_ACTIVE_ROLL_AGE_MS) {
            _rollStartTimes.delete(key);
            _activeRollIds.delete(key);
        }
    }
}

/**
 * Idempotently subscribe to Dice So Nice roll lifecycle hooks.
 * Tracks the Hooks object reference so test harnesses that replace globalThis.Hooks rebind cleanly.
 */
export function ensureDiceSoNiceObserver() {
    const hooks = globalThis.Hooks;
    if (!hooks || typeof hooks.on !== "function") return;
    if (_boundHooksRef === hooks) return;
    _boundHooksRef = hooks;

    hooks.on("diceSoNiceRollStart", (messageId) => {
        const now = _nowMs();
        const key = _normalizeRollKey(messageId);
        _activeRollIds.add(key);
        _rollStartTimes.set(key, now);
        _lastRollStartedAt = now;
    });

    hooks.on("diceSoNiceRollComplete", (messageId) => {
        const now = _nowMs();
        const key = _normalizeRollKey(messageId);
        let startedAt = _rollStartTimes.get(key);
        if (startedAt === undefined && _activeRollIds.size === 1) {
            const onlyKey = _activeRollIds.values().next().value;
            startedAt = _rollStartTimes.get(onlyKey);
            _rollStartTimes.delete(onlyKey);
            _activeRollIds.delete(onlyKey);
        } else {
            _rollStartTimes.delete(key);
            _activeRollIds.delete(key);
        }
        if (startedAt === undefined && _lastRollStartedAt > 0) {
            startedAt = _lastRollStartedAt;
        }
        if (typeof startedAt === "number") {
            const elapsed = Math.round(now - startedAt);
            if (elapsed >= MIN_MEASURED_DURATION_MS && elapsed <= MAX_MEASURED_DURATION_MS) {
                _lastRollDurationMs = elapsed;
            }
        }
        _lastRollCompletedAt = now;
    });
}

/**
 * Inspect whether Dice So Nice is installed/active and enabled for the current client.
 *
 * @returns {{
 *   moduleActive: boolean,
 *   clientEnabled: boolean,
 *   active: boolean,
 *   state: "active" | "client_disabled" | "inactive",
 *   lastRollDurationMs: number | null
 * }}
 */
export function getDiceSoNiceStatus() {
    const moduleActive = Boolean(globalThis.game?.modules?.get?.("dice-so-nice")?.active);
    if (!moduleActive) {
        return {
            moduleActive: false,
            clientEnabled: false,
            active: false,
            state: "inactive",
            lastRollDurationMs: null
        };
    }

    const d3d = globalThis.game?.dice3d;
    const clientEnabled = Boolean(
        d3d && (typeof d3d.isEnabled === "function" ? d3d.isEnabled() : true)
    );

    return {
        moduleActive: true,
        clientEnabled,
        active: clientEnabled,
        state: clientEnabled ? "active" : "client_disabled",
        lastRollDurationMs: _lastRollDurationMs
    };
}

/**
 * Check whether any 3D dice throw is currently rolling, queued, or animating.
 *
 * @returns {boolean}
 */
export function hasActive3dDice() {
    if (!getDiceSoNiceStatus().active) return false;

    const now = _nowMs();
    _pruneStaleActiveRolls(now);
    if (_activeRollIds.size > 0) return true;

    const d3d = globalThis.game?.dice3d;
    if (d3d?.box?.rolling || d3d?.box?.running || d3d?.box?._preparingThrow) return true;
    if ((d3d?.queue?.length ?? 0) > 0) return true;

    const recentMsgs = globalThis.game?.messages?.contents?.slice?.(-6) ?? [];
    for (const m of recentMsgs) {
        if (m?._dice3danimating) return true;
        if (d3d?.pendingThrows?.isPending?.(m?.id)) return true;
    }
    return false;
}

/**
 * Compute non-stacking remaining impact/finish delays after waiting for 3D dice to settle.
 *
 * @param {{ impactDelayMs?: number, finishDelayMs?: number, waitedMs?: number, had3dDice?: boolean, settleGraceMs?: number }} [opts]
 * @returns {{ impactDelayMs: number, finishDelayMs: number }}
 */
export function composeImpactDelay({
    impactDelayMs = 0,
    finishDelayMs = 0,
    waitedMs = 0,
    had3dDice = false,
    settleGraceMs = 0
} = {}) {
    const grace = had3dDice ? Math.max(0, Math.round(Number(settleGraceMs) || 0)) : 0;
    const waited = Math.max(0, Math.round(Number(waitedMs) || 0));
    const remImpact = Math.max(grace, Math.max(0, Math.round(Number(impactDelayMs) || 0) - waited));
    const remFinish = Math.max(remImpact, Math.max(0, Math.round(Number(finishDelayMs) || 0) - waited));
    return { impactDelayMs: remImpact, finishDelayMs: remFinish };
}

/**
 * Event-driven gate that invokes `callback` immediately (synchronously) when Dice So Nice
 * is inactive, disabled for the client, or already completed right before this hook fired,
 * and otherwise waits for `diceSoNiceRollComplete` (plus a bounded safety timeout).
 *
 * @param {(result: { waitedMs: number, had3dDice: boolean, settleGraceMs: number }) => void} callback
 * @param {{ settleGraceMs?: number, probeWindowMs?: number, safetyTimeoutMs?: number }} [opts]
 * @returns {{ promise: Promise<void>, cancel: () => void }}
 */
export function waitFor3dDiceSettle(callback, {
    settleGraceMs = 0,
    probeWindowMs = DEFAULT_PROBE_WINDOW_MS,
    safetyTimeoutMs = DEFAULT_SAFETY_TIMEOUT_MS
} = {}) {
    ensureDiceSoNiceObserver();

    if (!getDiceSoNiceStatus().active) {
        callback({ waitedMs: 0, had3dDice: false, settleGraceMs: 0 });
        return { promise: Promise.resolve(), cancel: () => {} };
    }

    const now = _nowMs();
    const activeNow = hasActive3dDice();
    if (!activeNow && _lastRollCompletedAt > 0 && (now - _lastRollCompletedAt) <= RECENT_COMPLETE_WINDOW_MS) {
        callback({ waitedMs: 0, had3dDice: false, settleGraceMs: 0 });
        return { promise: Promise.resolve(), cancel: () => {} };
    }

    const startedAt = now;
    const safeGrace = Math.max(0, Math.round(Number(settleGraceMs) || 0));
    const safeProbe = Math.max(0, Math.round(Number(probeWindowMs) || 0));
    const safeTimeout = Math.max(100, Math.round(Number(safetyTimeoutMs) || DEFAULT_SAFETY_TIMEOUT_MS));

    let finished = false;
    let hookId = null;
    let probeTimer = null;
    let pollTimer = null;
    let safetyTimer = null;
    let resolveDone = null;

    const promise = new Promise((resolve) => {
        resolveDone = resolve;
    });

    const cleanup = () => {
        if (hookId !== null && typeof globalThis.Hooks?.off === "function") {
            globalThis.Hooks.off("diceSoNiceRollComplete", hookId);
            hookId = null;
        }
        if (probeTimer !== null) {
            clearTimeout(probeTimer);
            probeTimer = null;
        }
        if (pollTimer !== null) {
            clearInterval(pollTimer);
            pollTimer = null;
        }
        if (safetyTimer !== null) {
            clearTimeout(safetyTimer);
            safetyTimer = null;
        }
    };

    const finish = (had3dDice) => {
        if (finished) return;
        finished = true;
        cleanup();
        const waitedMs = Math.max(0, Math.round(_nowMs() - startedAt));
        try {
            callback({
                waitedMs,
                had3dDice,
                settleGraceMs: had3dDice ? safeGrace : 0
            });
        } finally {
            resolveDone?.();
        }
    };

    const beginAwaitCompletion = () => {
        if (finished) return;
        const check = () => {
            if (finished) return;
            if (!hasActive3dDice()) finish(true);
        };
        if (typeof globalThis.Hooks?.on === "function") {
            hookId = globalThis.Hooks.on("diceSoNiceRollComplete", check);
        }
        pollTimer = setInterval(check, 60);
        safetyTimer = setTimeout(() => finish(true), safeTimeout);
    };

    if (activeNow) {
        beginAwaitCompletion();
    } else if (safeProbe <= 0) {
        finish(false);
    } else {
        probeTimer = setTimeout(() => {
            probeTimer = null;
            if (finished) return;
            if (hasActive3dDice()) {
                beginAwaitCompletion();
            } else {
                finish(false);
            }
        }, safeProbe);
    }

    const cancel = () => {
        if (finished) return;
        finished = true;
        cleanup();
        resolveDone?.();
    };

    return { promise, cancel };
}

/**
 * Reset internal observer state (used by automated tests).
 */
export function resetDiceSoNiceState() {
    _activeRollIds.clear();
    _rollStartTimes.clear();
    _boundHooksRef = null;
    _lastRollStartedAt = 0;
    _lastRollCompletedAt = 0;
    _lastRollDurationMs = null;
}
