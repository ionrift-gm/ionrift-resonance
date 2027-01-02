import { SOUND_EVENTS } from "../data/constants.js";
import { Logger } from "../utils/Logger.js";

const SPECIES_TO_SOUND_KEY = Object.freeze({
    pigeon: SOUND_EVENTS.FAUNA_PIGEON_STARTLE,
    rat: SOUND_EVENTS.FAUNA_RAT_SCATTER,
    spider: SOUND_EVENTS.FAUNA_SPIDER_SKITTER,
    crab: SOUND_EVENTS.FAUNA_CRAB_SCUTTLE,
    seagull: SOUND_EVENTS.FAUNA_SEAGULL_CALL,
    bat: SOUND_EVENTS.FAUNA_BAT_STARTLE
});

const SPECIES_TO_IDLE_SOUND_KEY = Object.freeze({
    pigeon: SOUND_EVENTS.FAUNA_PIGEON_IDLE,
    seagull: SOUND_EVENTS.FAUNA_SEAGULL_IDLE
});

/**
 * TokenLifeIntegration
 * Pluggable spatial startle/scatter and active-region bird idle audio consumer for Ionrift Token Life Scene Fauna.
 *
 * Listens to `ionrift.faunaStartled` and `ionrift.faunaIdle` (plus `ionrift-token-life.*` aliases) on the
 * active GM client, playing species-specific positional cues at the cluster's world coordinate `{ origin: { x, y } }`
 * whenever bound in a loaded SFX pack or calibration override.
 */
export class TokenLifeIntegration {
    static MODULE_ID = "ionrift-token-life";
    static MIN_VERSION = "0.1.0";
    static HOOK_PREFIX = "ionrift-token-life";
    static DEBOUNCE_MS = 400;
    static IDLE_DEBOUNCE_MS = 1500;

    /**
     * @param {import("../services/playback/SoundHandler.js").SoundHandler} handler
     */
    constructor(handler) {
        this.handler = handler;
        /** @type {Map<string, number>} regionKey -> last playback timestamp */
        this._lastPlayedByRegion = new Map();
    }

    static get isInstalled() {
        return Boolean(globalThis.game?.modules?.has?.(this.MODULE_ID));
    }

    static get isActive() {
        return Boolean(globalThis.game?.modules?.get?.(this.MODULE_ID)?.active);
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

    /**
     * Resolves the Resonance startle sound event key for a fauna species identifier.
     * @param {string} species
     * @returns {string|null}
     */
    static soundKeyForSpecies(species) {
        const clean = String(species ?? "").toLowerCase().trim();
        return SPECIES_TO_SOUND_KEY[clean] ?? null;
    }

    /**
     * Resolves the Resonance active-region idle sound event key for a fauna species identifier.
     * @param {string} species
     * @returns {string|null}
     */
    static idleSoundKeyForSpecies(species) {
        const clean = String(species ?? "").toLowerCase().trim();
        return SPECIES_TO_IDLE_SOUND_KEY[clean] ?? null;
    }

    registerHooks() {
        if (!TokenLifeIntegration.isActive) {
            Logger.log("TokenLifeIntegration | ionrift-token-life is not active, skipping hooks.");
            return;
        }

        if (!TokenLifeIntegration.isCompatible) {
            Logger.warn(`TokenLifeIntegration | ionrift-token-life is outdated (v${TokenLifeIntegration.version} installed, v${TokenLifeIntegration.MIN_VERSION}+ required). Sound hooks disabled.`);
            return;
        }

        Logger.log("TokenLifeIntegration | Registering Scene Fauna startle and idle sound hooks.");

        const onStartled = (data = {}) => {
            this.handleFaunaStartled(data);
        };
        const onIdle = (data = {}) => {
            this.handleFaunaIdle(data);
        };

        Hooks.on(`${TokenLifeIntegration.HOOK_PREFIX}.faunaStartled`, onStartled);
        Hooks.on("ionrift.faunaStartled", onStartled);
        Hooks.on(`${TokenLifeIntegration.HOOK_PREFIX}.faunaIdle`, onIdle);
        Hooks.on("ionrift.faunaIdle", onIdle);
    }

    /**
     * Handles a startled fauna event payload and dispatches spatial audio when bound.
     * @param {object} [data]
     * @returns {boolean}
     */
    handleFaunaStartled(data = {}) {
        const key = TokenLifeIntegration.soundKeyForSpecies(data.species);
        return this._dispatchSpatialCue(key, data, TokenLifeIntegration.DEBOUNCE_MS, "faunaStartled");
    }

    /**
     * Handles an active-region idle fauna event payload and dispatches spatial audio when bound.
     * @param {object} [data]
     * @returns {boolean}
     */
    handleFaunaIdle(data = {}) {
        const key = TokenLifeIntegration.idleSoundKeyForSpecies(data.species);
        return this._dispatchSpatialCue(key, data, TokenLifeIntegration.IDLE_DEBOUNCE_MS, "faunaIdle");
    }

    _dispatchSpatialCue(key, data = {}, debounceMs = 400, label = "fauna") {
        if (!globalThis.game?.user?.isGM) return false;
        if (!key) return false;

        const regionKey = `${data.sceneId || "scene"}:${data.regionId || "region"}:${key}`;
        const now = Date.now();
        const prev = this._lastPlayedByRegion.get(regionKey) ?? 0;
        if (now - prev < debounceMs) {
            return false;
        }
        this._lastPlayedByRegion.set(regionKey, now);

        const resolved = this.handler?.resolver?.resolveKeyDirect?.(key);
        if (!resolved || resolved === "__MUTED__") {
            return false;
        }

        const rawOrigin = data.origin;
        const origin = (rawOrigin && Number.isFinite(Number(rawOrigin.x)) && Number.isFinite(Number(rawOrigin.y)))
            ? { x: Number(rawOrigin.x), y: Number(rawOrigin.y) }
            : undefined;

        Logger.log(`TokenLifeIntegration | ${label} (${data.species}) -> ${key}`, origin);
        this.handler.play(key, { origin });
        return true;
    }
}
