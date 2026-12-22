const _pendingImpacts = new Map();

const _nowMs = () => (typeof performance?.now === "function" ? performance.now() : Date.now());

function _extractTokenKey(subject) {
    if (!subject) return null;
    if (typeof subject === "string") return subject;
    if (typeof subject.getActiveTokens === "function") {
        const activeToken = subject.getActiveTokens(true, false)?.[0];
        if (activeToken?.id) return activeToken.id;
        return subject.id ? `actor:${subject.id}` : null;
    }
    return subject.id ?? subject.document?.id ?? subject.object?.id ?? subject._id ?? null;
}

function _pruneExpired(queue, now) {
    return queue.filter((entry) => entry && entry.expiresAt > now);
}

function _toRemainingMs(targetAt, now) {
    const remaining = Math.round(targetAt - now);
    return remaining > 8 ? remaining : 0;
}

/**
 * Register an incoming weapon swing, projectile, or spell impact ETA for a target token
 * so Resonance defers crit, miss, hit, and pain/death vocal audio until visual contact.
 *
 * @param {Token|TokenDocument|Actor|string} targetTokenOrId
 * @param {number} delayMs - Milliseconds from now until visual contact
 * @param {{ durationMs?: number, ttlMs?: number }} [opts]
 * @returns {boolean}
 */
export function deferNextImpact(targetTokenOrId, delayMs, { durationMs = 0, ttlMs = 3200 } = {}) {
    const key = _extractTokenKey(targetTokenOrId);
    const parsedDelay = Number(delayMs);
    if (!key || !Number.isFinite(parsedDelay) || parsedDelay <= 0) return false;

    const now = _nowMs();
    const safeDelay = Math.min(4000, Math.max(0, Math.round(parsedDelay)));
    const safeDuration = Math.min(5000, Math.max(safeDelay, Math.round(Number(durationMs) || safeDelay)));
    const safeTtl = Math.max(safeDuration + 800, Number(ttlMs) || 3200);

    const queue = _pruneExpired(_pendingImpacts.get(key) ?? [], now);
    queue.push({
        impactAt: now + safeDelay,
        finishAt: now + safeDuration,
        expiresAt: now + safeTtl
    });
    if (queue.length > 8) queue.splice(0, queue.length - 8);
    _pendingImpacts.set(key, queue);
    return true;
}

/**
 * Read the next unexpired impact ETA for a target without consuming it.
 *
 * @param {Token|TokenDocument|Actor|string} targetTokenOrId
 * @returns {{ impactDelayMs: number, finishDelayMs: number }}
 */
export function peekNextImpact(targetTokenOrId) {
    const key = _extractTokenKey(targetTokenOrId);
    if (!key) return { impactDelayMs: 0, finishDelayMs: 0 };

    const rawQueue = _pendingImpacts.get(key);
    if (!rawQueue?.length) return { impactDelayMs: 0, finishDelayMs: 0 };

    const now = _nowMs();
    const queue = _pruneExpired(rawQueue, now);
    if (queue.length === 0) {
        _pendingImpacts.delete(key);
        return { impactDelayMs: 0, finishDelayMs: 0 };
    }
    _pendingImpacts.set(key, queue);
    const head = queue[0];
    return {
        impactDelayMs: _toRemainingMs(head.impactAt, now),
        finishDelayMs: _toRemainingMs(head.finishAt, now)
    };
}

/**
 * Pop and return the next unexpired impact ETA for a target.
 *
 * @param {Token|TokenDocument|Actor|string} targetTokenOrId
 * @returns {{ impactDelayMs: number, finishDelayMs: number }}
 */
export function consumeNextImpact(targetTokenOrId) {
    const key = _extractTokenKey(targetTokenOrId);
    if (!key) return { impactDelayMs: 0, finishDelayMs: 0 };

    const rawQueue = _pendingImpacts.get(key);
    if (!rawQueue?.length) return { impactDelayMs: 0, finishDelayMs: 0 };

    const now = _nowMs();
    const queue = _pruneExpired(rawQueue, now);
    if (queue.length === 0) {
        _pendingImpacts.delete(key);
        return { impactDelayMs: 0, finishDelayMs: 0 };
    }
    const head = queue.shift();
    if (queue.length === 0) _pendingImpacts.delete(key);
    else _pendingImpacts.set(key, queue);

    return {
        impactDelayMs: _toRemainingMs(head.impactAt, now),
        finishDelayMs: _toRemainingMs(head.finishAt, now)
    };
}

/**
 * Peek the maximum unexpired impact/finish delays across multiple targets.
 *
 * @param {Iterable<Token|TokenDocument|Actor|string>} targets
 * @returns {{ impactDelayMs: number, finishDelayMs: number }}
 */
export function peekMaxImpact(targets) {
    let impactDelayMs = 0;
    let finishDelayMs = 0;
    for (const target of Array.from(targets ?? [])) {
        const entry = peekNextImpact(target);
        if (entry.impactDelayMs > impactDelayMs) impactDelayMs = entry.impactDelayMs;
        if (entry.finishDelayMs > finishDelayMs) finishDelayMs = entry.finishDelayMs;
    }
    return { impactDelayMs, finishDelayMs };
}

/**
 * Consume the next unexpired impact ETA for every target and return the maximum delays.
 *
 * @param {Iterable<Token|TokenDocument|Actor|string>} targets
 * @returns {{ impactDelayMs: number, finishDelayMs: number }}
 */
export function consumeMaxImpact(targets) {
    let impactDelayMs = 0;
    let finishDelayMs = 0;
    for (const target of Array.from(targets ?? [])) {
        const entry = consumeNextImpact(target);
        if (entry.impactDelayMs > impactDelayMs) impactDelayMs = entry.impactDelayMs;
        if (entry.finishDelayMs > finishDelayMs) finishDelayMs = entry.finishDelayMs;
    }
    return { impactDelayMs, finishDelayMs };
}

/**
 * Clear pending impact deferrals for a single target or all targets.
 *
 * @param {Token|TokenDocument|Actor|string|null} [targetTokenOrId=null]
 */
export function clearPendingImpacts(targetTokenOrId = null) {
    if (targetTokenOrId === null || targetTokenOrId === undefined) {
        _pendingImpacts.clear();
        return;
    }
    const key = _extractTokenKey(targetTokenOrId);
    if (key) _pendingImpacts.delete(key);
}
