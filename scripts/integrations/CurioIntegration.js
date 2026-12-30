import { SOUND_EVENTS, isFeatureFlagEnabled } from "../data/constants.js";
import { originFromActor } from "../services/playback/SoundOrigin.js";
import { Logger } from "../utils/Logger.js";

const REACTION_DELAY_MS = 450;
const DIRECT_CONSUME_FALLBACK_MS = 180;
const STANDALONE_PURGE_FALLBACK_MS = 80;
const STAGGER_SLOSH_COOLDOWN_MS = 2800;

/**
 * CurioIntegration (Incubated)
 * Listens to Ionrift Curio shop counter, tavern coin, and revelry hooks:
 *   - Commerce: merchant shop till (`CURIO_TILL_SALE`), tavern/inn coin jangle (`CURIO_COIN_SALE`),
 *     and house tab chalk/ledger tallies (`CURIO_TAB_TALLY`)
 *   - Tavern Rail & Revelry: drink pours/rounds (`CURIO_DRINK_POUR`), sips (`CURIO_DRINK_SIP`),
 *     chugs (`CURIO_DRINK_GULP`), spilled/staggered sloshes (`CURIO_DRINK_SPILL`),
 *     shared tipsy hiccups (`CURIO_REVEL_HICCUP`), Masculine/Feminine identity-routed belches,
 *     and non-graphic purge floor spatters (`CURIO_REVEL_PURGE`)
 *
 * Gated behind `isFeatureFlagEnabled("CURIO_INCUBATION")` (auto-enabled when
 * `ionrift-curio` or `ionrift-devtools` is active; hidden on clean public installs).
 */
export class CurioIntegration {
    static MODULE_ID = "ionrift-curio";
    static MIN_VERSION = "0.1.0";
    static HOOK_PREFIX = "ionrift-curio";

    /**
     * @param {import("../services/playback/SoundHandler.js").SoundHandler} handler
     */
    constructor(handler) {
        this.handler = handler;
        this._lastIntoxByActor = new Map();
        this._lastTabCountByVenue = new Map();
        this._pendingConsumption = new Map();
        this._pendingPurge = new Map();
        this._lastStaggerSloshAt = new Map();
    }

    static get isIncubationEnabled() {
        return isFeatureFlagEnabled("CURIO_INCUBATION");
    }

    static get isInstalled() {
        return this.isIncubationEnabled && Boolean(globalThis.game?.modules?.has?.(this.MODULE_ID));
    }

    static get isActive() {
        return this.isIncubationEnabled && Boolean(globalThis.game?.modules?.get?.(this.MODULE_ID)?.active);
    }

    static get version() {
        return globalThis.game?.modules?.get?.(this.MODULE_ID)?.version ?? null;
    }

    static get isCompatible() {
        if (!this.isActive) return false;
        const current = this.version;
        if (!current) return true;
        return !foundry.utils.isNewerVersion(this.MIN_VERSION, current);
    }

    registerHooks() {
        if (!CurioIntegration.isIncubationEnabled) {
            return;
        }
        if (!CurioIntegration.isActive) {
            Logger.log("CurioIntegration | ionrift-curio is not active, skipping hooks.");
            return;
        }
        if (!CurioIntegration.isCompatible) {
            Logger.warn(`CurioIntegration | ionrift-curio is outdated (v${CurioIntegration.version} installed, v${CurioIntegration.MIN_VERSION}+ required). Sound hooks disabled.`);
            return;
        }

        Logger.log("CurioIntegration | Registering incubated Curio commerce and tavern revelry sound hooks.");

        const on = (name, fn) => {
            Hooks.on(`${CurioIntegration.HOOK_PREFIX}.${name}`, (...args) => {
                if (!globalThis.game?.user?.isGM) return;
                if (!CurioIntegration.isIncubationEnabled) return;
                fn(...args);
            });
        };

        on("actorPurged", (data = {}) => this._onActorPurged(data));
        on("drinkConsumed", (data = {}) => this._onDrinkConsumed(data));
        on("intoxicationChanged", (data = {}) => this._onIntoxicationChanged(data));
        on("stateChanged", (info = {}) => this._onStateChanged(info));

        Hooks.on("updateToken", (doc, change, options) => {
            if (!globalThis.game?.user?.isGM) return;
            if (!CurioIntegration.isIncubationEnabled) return;
            this._onTokenMoved(doc, change, options);
        });
    }

    _resolveActor(actorId) {
        if (!actorId) return null;
        return globalThis.game?.actors?.get?.(actorId) ?? null;
    }

    _resolveActorOrigin(actorId) {
        const actor = this._resolveActor(actorId);
        return actor ? (originFromActor(actor) || undefined) : undefined;
    }

    _isFeminineActor(actorId) {
        const actor = this._resolveActor(actorId);
        if (!actor) return false;
        const identity = actor.getFlag?.("ionrift-resonance", "identity")
            ?? actor.flags?.["ionrift-resonance"]?.identity
            ?? "";
        return String(identity).toLowerCase() === "feminine";
    }

    _belchKeyForActor(actorId) {
        return this._isFeminineActor(actorId)
            ? SOUND_EVENTS.CURIO_REVEL_BELCH_FEMININE
            : SOUND_EVENTS.CURIO_REVEL_BELCH;
    }

    _resolveVenue(venueId) {
        if (!venueId) return null;
        return globalThis.game?.ionrift?.curio?.venues?.getVenue?.(venueId, { includeClosed: true }) ?? null;
    }

    /**
     * Merchant shops use the mechanical counter till (`CURIO_TILL_SALE`),
     * whereas hospitality/taverns use the coin-pouch jangle (`CURIO_COIN_SALE`).
     */
    _saleKeyForVenue(venueId, { forceTavernCoin = false, forceMerchantTill = false } = {}) {
        if (forceTavernCoin) return SOUND_EVENTS.CURIO_COIN_SALE;
        if (forceMerchantTill) return SOUND_EVENTS.CURIO_TILL_SALE;
        const venue = this._resolveVenue(venueId);
        const vType = String(venue?.type ?? venue?.venueType ?? "").toLowerCase();
        if (vType === "hospitality" || vType === "tavern" || vType === "inn") {
            return SOUND_EVENTS.CURIO_COIN_SALE;
        }
        if (vType === "shop") {
            return SOUND_EVENTS.CURIO_TILL_SALE;
        }
        // Hybrid or unknown: if it has wares and no menu, treat as merchant till; if hospitality-heavy, coin jangle
        const hasWares = Array.isArray(venue?.wares) && venue.wares.length > 0;
        const hasMenu = Array.isArray(venue?.menu) && venue.menu.length > 0;
        if (hasMenu && !hasWares) return SOUND_EVENTS.CURIO_COIN_SALE;
        return SOUND_EVENTS.CURIO_TILL_SALE;
    }

    _readActorIntoxication(actorId) {
        if (!actorId) return 0;
        if (this._lastIntoxByActor.has(actorId)) {
            return this._lastIntoxByActor.get(actorId) ?? 0;
        }
        const actor = this._resolveActor(actorId);
        const raw = Number(actor?.flags?.[CurioIntegration.MODULE_ID]?.hospitality?.intoxication) || 0;
        return Math.max(0, Math.min(5, Math.floor(raw)));
    }

    _findMenuItem(itemId, venueId = null) {
        if (!itemId) return null;
        const venueSvc = globalThis.game?.ionrift?.curio?.venues;
        if (!venueSvc) return null;
        if (venueId && typeof venueSvc.getVenue === "function") {
            const venue = venueSvc.getVenue(venueId, { includeClosed: true });
            const found = venue?.menu?.find?.((m) => m?.id === itemId);
            if (found) return found;
        }
        if (typeof venueSvc.getVenues === "function") {
            for (const venue of venueSvc.getVenues({ includeClosed: true }) ?? []) {
                const found = venue?.menu?.find?.((m) => m?.id === itemId);
                if (found) return found;
            }
        }
        return null;
    }

    _detectTabCharge(venueId) {
        if (!venueId) return false;
        const venue = this._resolveVenue(venueId);
        if (!venue) return false;

        const hasOpenTab = Boolean(venue.activeTab?.sponsorActorId);
        const curCount = hasOpenTab && Array.isArray(venue.activeTab?.entries)
            ? venue.activeTab.entries.length
            : 0;
        const prevCount = this._lastTabCountByVenue.get(venueId) ?? 0;
        this._lastTabCountByVenue.set(venueId, curCount);

        return hasOpenTab && curCount > prevCount;
    }

    _clearPendingConsumption(actorId) {
        const existing = this._pendingConsumption.get(actorId);
        if (existing?.fallbackTimer) {
            clearTimeout(existing.fallbackTimer);
        }
        this._pendingConsumption.delete(actorId);
        return existing ?? null;
    }

    _clearPendingPurge(actorId) {
        const timer = this._pendingPurge.get(actorId);
        if (timer) {
            clearTimeout(timer);
        }
        this._pendingPurge.delete(actorId);
    }

    _onActorPurged(data = {}) {
        const { actorId } = data;
        if (!actorId) return;
        this._clearPendingPurge(actorId);
        const timer = setTimeout(() => {
            this._pendingPurge.delete(actorId);
            const origin = this._resolveActorOrigin(actorId);
            this._playCue(SOUND_EVENTS.CURIO_REVEL_PURGE, { origin });
        }, STANDALONE_PURGE_FALLBACK_MS);
        this._pendingPurge.set(actorId, timer);
    }

    _onDrinkConsumed(data = {}) {
        const { actorId, itemId, isDrink, isAlcohol, intoxication, purged } = data;
        if (!actorId) return;

        if (purged) {
            this._clearPendingPurge(actorId);
        }

        const nextIntox = Math.max(0, Number(intoxication) || 0);
        const prevIntox = this._readActorIntoxication(actorId);
        this._lastIntoxByActor.set(actorId, nextIntox);

        if (!isDrink) {
            this._clearPendingConsumption(actorId);
            if (purged) {
                const origin = this._resolveActorOrigin(actorId);
                this._playCue(SOUND_EVENTS.CURIO_REVEL_PURGE, { origin });
            }
            return;
        }

        this._clearPendingConsumption(actorId);
        const item = this._findMenuItem(itemId);
        const fxType = item?.revelEffect?.canvasFx ?? "";

        let reaction = null;
        if (purged) {
            reaction = SOUND_EVENTS.CURIO_REVEL_PURGE;
        } else if (fxType === "ember_belch") {
            reaction = this._belchKeyForActor(actorId);
        } else if (fxType === "dizzy_stars") {
            reaction = SOUND_EVENTS.CURIO_REVEL_HICCUP;
        } else if (isAlcohol && nextIntox > prevIntox) {
            if (nextIntox >= 4) {
                reaction = this._belchKeyForActor(actorId);
            } else if (nextIntox >= 2) {
                reaction = SOUND_EVENTS.CURIO_REVEL_HICCUP;
            }
        }

        const entry = {
            actorId,
            itemId,
            isDrink: true,
            isAlcohol: Boolean(isAlcohol),
            intoxication: nextIntox,
            purged: Boolean(purged),
            reaction,
            at: Date.now(),
            fallbackTimer: null
        };

        entry.fallbackTimer = setTimeout(() => {
            const cur = this._pendingConsumption.get(actorId);
            if (cur !== entry) return;
            this._pendingConsumption.delete(actorId);
            const origin = this._resolveActorOrigin(actorId);
            this._playCue(SOUND_EVENTS.CURIO_DRINK_GULP, { origin });
            if (entry.reaction) {
                this._playCue(entry.reaction, { origin, delay: REACTION_DELAY_MS });
            }
        }, DIRECT_CONSUME_FALLBACK_MS);

        this._pendingConsumption.set(actorId, entry);
    }

    _onIntoxicationChanged(data = {}) {
        const { actorId, intoxication } = data;
        if (!actorId) return;

        const prevIntox = this._readActorIntoxication(actorId);
        const hasExplicitLevel = intoxication !== undefined && intoxication !== null;
        const nextIntox = hasExplicitLevel
            ? Math.max(0, Number(intoxication) || 0)
            : this._readActorIntoxication(actorId);

        this._lastIntoxByActor.set(actorId, nextIntox);

        const pending = this._pendingConsumption.get(actorId);
        const isActiveDrinker = Boolean(pending && (Date.now() - pending.at) < 250);
        if (!isActiveDrinker && hasExplicitLevel && nextIntox > prevIntox && nextIntox >= 1) {
            const origin = this._resolveActorOrigin(actorId);
            this._playCue(SOUND_EVENTS.CURIO_REVEL_HICCUP, { origin });
        }
    }

    _onTokenMoved(doc, change, options) {
        if (!doc) return;
        const movedXY = change?.x !== undefined || change?.y !== undefined;
        const wasDrunkAdjusted = Boolean(options?.ionriftDrunkAdjusted);
        if (!movedXY && !wasDrunkAdjusted) return;

        const actorId = doc.actor?.id ?? doc.actorId ?? null;
        if (!actorId) return;

        const intox = this._readActorIntoxication(actorId);
        if (intox < 2) return;

        const inCombat = Boolean(globalThis.game?.combat?.started);
        if (inCombat && intox < 4) return;

        const queued = globalThis.game?.ionrift?.curio?.venues?.getQueuedDrinksForActor?.(actorId) ?? [];
        const hasDrinkInHand = Array.isArray(queued) && queued.length > 0;
        if (!wasDrunkAdjusted && !hasDrinkInHand) return;

        const now = Date.now();
        const prevAt = this._lastStaggerSloshAt.get(actorId) ?? 0;
        if (now - prevAt < STAGGER_SLOSH_COOLDOWN_MS) return;
        this._lastStaggerSloshAt.set(actorId, now);

        const origin = doc.id ? { tokenId: doc.id } : this._resolveActorOrigin(actorId);
        this._playCue(SOUND_EVENTS.CURIO_DRINK_SPILL, { origin });
    }

    _onStateChanged(info = {}) {
        const action = info.action;
        if (!action) return;

        const venueId = info.venueId ?? null;
        const chargedToTab = this._detectTabCharge(venueId);

        switch (action) {
            case "openTab":
                this._playCue(SOUND_EVENTS.CURIO_TAB_TALLY);
                break;

            case "buyWare":
            case "sellItem":
            case "resolveHaggle":
                this._playCue(this._saleKeyForVenue(venueId, { forceMerchantTill: true }));
                break;

            case "settleTab":
                this._playCue(this._saleKeyForVenue(venueId));
                break;

            case "orderService":
                this._playCue(chargedToTab ? SOUND_EVENTS.CURIO_TAB_TALLY : this._saleKeyForVenue(venueId));
                break;

            case "bookLodging":
            case "coverPartyLodging":
                this._playCue(chargedToTab ? SOUND_EVENTS.CURIO_TAB_TALLY : SOUND_EVENTS.CURIO_COIN_SALE);
                break;

            case "orderMenu": {
                if (info.queued) {
                    if (chargedToTab) {
                        this._playCue(SOUND_EVENTS.CURIO_TAB_TALLY);
                        this._playCue(SOUND_EVENTS.CURIO_DRINK_POUR, { delay: 220 });
                    } else {
                        this._playCue(SOUND_EVENTS.CURIO_DRINK_POUR);
                    }
                    break;
                }

                const recentDrinkEntry = [...this._pendingConsumption.values()]
                    .find((e) => e.isDrink && (Date.now() - e.at) < 500);
                if (recentDrinkEntry) {
                    this._clearPendingConsumption(recentDrinkEntry.actorId);
                    const origin = this._resolveActorOrigin(recentDrinkEntry.actorId);
                    this._playCue(SOUND_EVENTS.CURIO_DRINK_GULP, { origin });
                    if (recentDrinkEntry.reaction) {
                        this._playCue(recentDrinkEntry.reaction, { origin, delay: REACTION_DELAY_MS });
                    }
                } else {
                    this._playCue(chargedToTab ? SOUND_EVENTS.CURIO_TAB_TALLY : SOUND_EVENTS.CURIO_COIN_SALE);
                }
                break;
            }

            case "buyRound":
                if (info.roundId) {
                    if (chargedToTab) {
                        this._playCue(SOUND_EVENTS.CURIO_TAB_TALLY);
                        this._playCue(SOUND_EVENTS.CURIO_DRINK_POUR, { delay: 220 });
                    } else {
                        this._playCue(SOUND_EVENTS.CURIO_DRINK_POUR);
                    }
                } else {
                    this._playCue(chargedToTab ? SOUND_EVENTS.CURIO_TAB_TALLY : SOUND_EVENTS.CURIO_COIN_SALE);
                }
                break;

            case "sipQueuedDrink": {
                const actorId = info.actorId ?? null;
                const pending = actorId ? this._clearPendingConsumption(actorId) : null;
                const origin = this._resolveActorOrigin(actorId);
                const sipsRemaining = Number(info.sipsRemaining ?? 0);
                const primaryKey = sipsRemaining > 0
                    ? SOUND_EVENTS.CURIO_DRINK_SIP
                    : SOUND_EVENTS.CURIO_DRINK_GULP;
                this._playCue(primaryKey, { origin });
                if (pending?.reaction) {
                    this._playCue(pending.reaction, { origin, delay: REACTION_DELAY_MS });
                }
                break;
            }

            case "chugQueuedDrink":
            case "acceptRoundDrink": {
                const actorId = info.actorId ?? null;
                const pending = actorId ? this._clearPendingConsumption(actorId) : null;
                const origin = this._resolveActorOrigin(actorId);
                this._playCue(SOUND_EVENTS.CURIO_DRINK_GULP, { origin });

                const chugReaction = pending?.reaction
                    || (!pending?.purged && pending?.isAlcohol && (pending?.intoxication ?? 0) >= 3
                        ? this._belchKeyForActor(actorId)
                        : null);
                if (chugReaction) {
                    this._playCue(chugReaction, { origin, delay: REACTION_DELAY_MS });
                }
                break;
            }

            case "ditchQueuedDrink":
                if (info.passed === false) {
                    const origin = this._resolveActorOrigin(info.actorId ?? null);
                    this._playCue(SOUND_EVENTS.CURIO_DRINK_SPILL, { origin });
                }
                break;

            case "soberUp":
                if (info.actorId) {
                    this._lastIntoxByActor.set(info.actorId, 0);
                } else {
                    this._lastIntoxByActor.clear();
                }
                break;

            case "clearTab":
            case "completeNightStay":
                if (venueId) this._lastTabCountByVenue.set(venueId, 0);
                if (action === "completeNightStay") this._lastIntoxByActor.clear();
                break;

            default:
                break;
        }
    }

    _playCue(key, options = {}) {
        const cleanOpts = {};
        if (options.origin) cleanOpts.origin = options.origin;
        if (options.delay > 0) cleanOpts.delay = options.delay;
        Logger.log(`CurioIntegration | ${key}`, cleanOpts);
        this.handler.play(key, cleanOpts);
    }
}
