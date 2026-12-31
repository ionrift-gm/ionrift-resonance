import { SOUND_EVENTS } from "../data/constants.js";
import { Logger } from "../utils/Logger.js";

const AIRBORNE_STATUS_IDS = new Set([
    "flying",
    "fly",
    "hover",
    "hovering",
    "levitate",
    "levitating",
    "airborne",
    "flight",
    "incorporeal",
    "ethereal"
]);

const AIRBORNE_MOVEMENT_ACTIONS = new Set([
    "fly",
    "hover",
    "blink",
    "teleport",
    "burrow"
]);

const FLYER_NAME_RE = /\b(butterfly|moth|flickerfly|wasp|bee|hornet|dragonfly|mosquito|stirge|bat|eagle|hawk|falcon|owl|raven|crow|vulture|roc|gull|seagull|albatross|harpy|griffon|hippogriff|pegasus|peryton|manticore|wyvern|dragon|drake|wyrm|pseudodragon|faerie dragon|dragonnel|pteranodon|quetzalcoatlus|cockatrice|couatl|gargoyle|pixie|sprite|angel|deva|planetar|solar|mephit|flameskull|demilich|beholder|spectator|gauth|death tyrant|wraith|ghost|specter|spectre|poltergeist|banshee|wisp|phantom|air elemental|djinni|invisible stalker|flying sword|cloaker|darkmantle|imp|quasit|spined devil|erinyes|vrock|chasme|aarakocra|owlin)\b/i;

const FLIGHTLESS_NAME_RE = /\b(penguin|ostrich|cassowary|emu|kiwi|dragon turtle|sea drake|river drake)\b/i;

const PASSIVE_FLIGHT_ITEM_RE = /^(fly|flight|flying|hover|hovering|incorporeal movement|air form|wings|winged|aerial\b)/i;

const NON_INNATE_ITEM_TYPES = new Set([
    "spell",
    "consumable",
    "loot",
    "equipment",
    "weapon",
    "container",
    "backpack",
    "tool"
]);

/**
 * WaterlineIntegration
 * Couples Ionrift Waterline regions with Ionrift Resonance spatial water movement foley:
 *   - WATERLINE_ENTER: Token steps from dry land into a water body
 *   - WATERLINE_WADE:  Token moves/sloshes from one water space to another
 *   - WATERLINE_EXIT:  Token steps out of a water body onto dry land
 *
 * Tracks TokenDocument coordinates across canvasReady, createToken, preUpdateToken,
 * and updateToken, evaluating points against WaterManager.isPointInWater (with a
 * synchronous RegionDocument#testPoint fallback while shaders are warming up).
 */
export class WaterlineIntegration {
    static MODULE_ID = "ionrift-waterline";
    static MIN_VERSION = "1.0.0";
    static HOOK_PREFIX = "ionrift-waterline";
    /** Cadence between discrete footsteps when a token drags across multiple water squares. */
    static STEP_CADENCE_MS = 320;
    /** Maximum queued water footsteps for a single multi-square drag move. */
    static MAX_DRAG_STEPS = 4;
    /** Minimum interval between repeated identical cues on the same token. */
    static DEBOUNCE_MS = 140;

    /**
     * @param {import("../services/playback/SoundHandler.js").SoundHandler} handler
     */
    constructor(handler) {
        this.handler = handler;
        /** @type {Map<string, { x: number, y: number, elevation: number }>} tokenId -> canonical center */
        this._tokenPositions = new Map();
        /** @type {Map<string, { x: number, y: number, elevation: number }>} tokenId -> pre-update center */
        this._preUpdatePositions = new Map();
        /** @type {Map<string, { at: number, key: string }>} tokenId -> last cue metadata */
        this._lastStep = new Map();
        /** @type {Promise<void>} Serializes scene AmbientSound reconciliation batches */
        this._emitterSyncQueue = Promise.resolve();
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

    registerHooks() {
        if (!WaterlineIntegration.isActive) {
            Logger.log("WaterlineIntegration | ionrift-waterline is not active, skipping hooks.");
            return;
        }

        if (!WaterlineIntegration.isCompatible) {
            Logger.warn(`WaterlineIntegration | ionrift-waterline is outdated (v${WaterlineIntegration.version} installed, v${WaterlineIntegration.MIN_VERSION}+ required). Sound hooks disabled.`);
            return;
        }

        Logger.log("WaterlineIntegration | Registering Waterline movement sound hooks.");

        const wmInit = game?.ionrift?.waterManager ?? globalThis.WaterManager;
        if (wmInit) wmInit.externalEmitterSyncActive = true;

        // 1. Seed token positions on canvasReady (and immediately if canvas is already ready)
        if (canvas?.ready) {
            this._snapshotSceneTokens();
            if (game.user?.isGM && canvas?.scene) {
                void this.reconcileSceneEmitters();
            }
        }
        Hooks.on("canvasReady", () => {
            this._preUpdatePositions.clear();
            this._lastStep.clear();
            this._snapshotSceneTokens();
            if (game.user?.isGM && canvas?.scene) {
                void this.reconcileSceneEmitters();
            }
        });

        // 2. Keep token position map synced across token lifecycle
        Hooks.on("createToken", (tokenDoc) => {
            if (!tokenDoc?.id) return;
            this._tokenPositions.set(tokenDoc.id, this._getTokenCenter(tokenDoc));
        });

        Hooks.on("deleteToken", (tokenDoc) => {
            if (!tokenDoc?.id) return;
            this._preUpdatePositions.delete(tokenDoc.id);
            this._tokenPositions.delete(tokenDoc.id);
            this._lastStep.delete(tokenDoc.id);
        });

        Hooks.on("preUpdateToken", (tokenDoc, change) => {
            if (!tokenDoc?.id) return;
            if (change.x === undefined && change.y === undefined && change.elevation === undefined) return;
            const prePos = this._getTokenCenter(tokenDoc);
            this._preUpdatePositions.set(tokenDoc.id, prePos);
            if (!this._tokenPositions.has(tokenDoc.id)) {
                this._tokenPositions.set(tokenDoc.id, prePos);
            }
        });

        // 3. Evaluate water entry, wading, and exit on token movement
        Hooks.on("updateToken", (tokenDoc, change, options) => {
            this._onUpdateToken(tokenDoc, change, options);
        });

        // 4. Explicit hook listeners for external / macro triggers
        const onExplicit = (name, key) => {
            const handler = (data = {}) => {
                if (!game.user?.isGM) return;
                const tokenDoc = data.tokenDoc ?? data.token?.document ?? data.token ?? null;
                if (tokenDoc && !this._canTokenInteractWithWater(tokenDoc)) return;
                const origin = data.origin
                    || (tokenDoc ? this._getTokenCenter(tokenDoc) : undefined);
                this._playWaterCue(key, origin);
            };
            Hooks.on(`${WaterlineIntegration.HOOK_PREFIX}.${name}`, handler);
            Hooks.on(`waterline.${name}`, handler);
        };

        onExplicit("waterEnter", SOUND_EVENTS.WATERLINE_ENTER);
        onExplicit("waterWade", SOUND_EVENTS.WATERLINE_WADE);
        onExplicit("waterExit", SOUND_EVENTS.WATERLINE_EXIT);

        // 5. Spatial Waterbody AmbientSound emitter synchronization
        Hooks.on(`${WaterlineIntegration.HOOK_PREFIX}.audioPlanChanged`, (payload = {}) => {
            if (!game.user?.isGM || !canvas?.scene) return;
            const forceReseed = Boolean(payload?.forceReseed);
            if (payload?.regionId) {
                void this.reconcileRegionEmitters(payload.regionId, { forceReseed });
            } else {
                void this.reconcileSceneEmitters({ forceReseed });
            }
        });

        Hooks.on("deleteRegion", (regionDoc) => {
            if (!game.user?.isGM || !canvas?.scene || !regionDoc?.id) return;
            void this.reconcileRegionEmitters(regionDoc.id);
        });

        Hooks.on("updateSetting", (setting) => {
            if (!game.user?.isGM || !canvas?.scene) return;
            const key = setting?.key;
            if (
                key === "ionrift-resonance.customSoundBindings"
                || key === "ionrift-resonance.overlayWorldState"
                || key === "ionrift-library.overlayWorldState"
                || key === "ionrift-resonance.cachedMergedBindings"
            ) {
                void this.reconcileSceneEmitters();
            }
        });

        Hooks.on("ionrift.overlayContentChanged", (detail) => {
            if (detail?.moduleId !== "ionrift-resonance") return;
            setTimeout(() => {
                if (game.user?.isGM && canvas?.scene) {
                    void this.reconcileSceneEmitters();
                }
            }, 60);
        });
    }

    /**
     * Queue a full-scene reconciliation of all Waterline spatial AmbientSound emitters.
     * @param {{ forceReseed?: boolean }} [options={}]
     * @returns {Promise<void>}
     */
    reconcileSceneEmitters(options = {}) {
        return this._enqueueEmitterSync(async () => {
            const scene = canvas?.scene;
            if (!game.user?.isGM || !scene || !scene.sounds) return;
            if (typeof scene.createEmbeddedDocuments !== "function") return;

            const wm = game?.ionrift?.waterManager ?? globalThis.WaterManager;
            if (typeof wm?.getEmitterPlan !== "function") return;

            const regions = Array.from(scene.regions?.values?.() ?? scene.regions?.contents ?? scene.regions ?? []);
            const activeRegionIds = new Set();
            const toCreate = [];
            const toUpdate = [];
            const toDeleteSet = new Set();

            for (const regionDoc of regions) {
                if (!regionDoc?.id) continue;
                activeRegionIds.add(regionDoc.id);
                const plan = wm.getEmitterPlan(regionDoc);
                this._collectRegionEmitterDiff(scene, regionDoc.id, plan, options, {
                    toCreate,
                    toUpdate,
                    toDeleteSet
                });
            }

            // Prune orphaned Waterline emitters whose parent Region no longer exists
            const allSounds = Array.from(scene.sounds?.values?.() ?? scene.sounds?.contents ?? scene.sounds ?? []);
            for (const soundDoc of allSounds) {
                const resFlags = soundDoc?.flags?.["ionrift-resonance"];
                const wlFlags = soundDoc?.flags?.["ionrift-waterline"];
                if (!resFlags?.isWaterlineEmitter && !wlFlags?.isWaterlineEmitter) continue;
                const rid = resFlags?.waterlineRegionId ?? wlFlags?.regionId;
                const sid = soundDoc.id ?? soundDoc._id;
                if (sid && (!rid || !activeRegionIds.has(rid))) {
                    toDeleteSet.add(sid);
                }
            }

            await this._applyEmitterBatch(scene, {
                toCreate,
                toUpdate,
                toDelete: Array.from(toDeleteSet)
            });
        });
    }

    /**
     * Queue a single-region reconciliation of Waterline spatial AmbientSound emitters.
     * @param {string} regionId
     * @param {{ forceReseed?: boolean }} [options={}]
     * @returns {Promise<void>}
     */
    reconcileRegionEmitters(regionId, options = {}) {
        if (!regionId) return this.reconcileSceneEmitters(options);
        return this._enqueueEmitterSync(async () => {
            const scene = canvas?.scene;
            if (!game.user?.isGM || !scene || !scene.sounds) return;
            if (typeof scene.createEmbeddedDocuments !== "function") return;

            const wm = game?.ionrift?.waterManager ?? globalThis.WaterManager;
            const regionsCol = scene.regions;
            const regionDoc = typeof regionsCol?.get === "function"
                ? regionsCol.get(regionId)
                : Array.from(regionsCol?.values?.() ?? regionsCol?.contents ?? regionsCol ?? []).find(r => r?.id === regionId);

            const plan = (regionDoc && typeof wm?.getEmitterPlan === "function")
                ? wm.getEmitterPlan(regionDoc)
                : null;

            const toCreate = [];
            const toUpdate = [];
            const toDeleteSet = new Set();

            this._collectRegionEmitterDiff(scene, regionId, plan, options, {
                toCreate,
                toUpdate,
                toDeleteSet
            });

            await this._applyEmitterBatch(scene, {
                toCreate,
                toUpdate,
                toDelete: Array.from(toDeleteSet)
            });
        });
    }

    /**
     * Compute create/update/delete operations for one Waterline region's AmbientSound emitters.
     * Materializes tangible native AmbientSound documents even before audio loops are bound
     * (using path: "" until Resonance Calibration assigns loops), and assigns distinct audio
     * loop variations round-robin along spatial seed order to avoid phase comb filtering.
     */
    _collectRegionEmitterDiff(scene, regionId, plan, options, buckets) {
        const { toCreate, toUpdate, toDeleteSet } = buckets;
        const forceReseed = Boolean(options?.forceReseed);

        const allSounds = Array.from(scene.sounds?.values?.() ?? scene.sounds?.contents ?? scene.sounds ?? []);
        const existing = allSounds
            .filter(s => {
                const rf = s?.flags?.["ionrift-resonance"];
                const wf = s?.flags?.["ionrift-waterline"];
                const isEmitter = rf?.isWaterlineEmitter === true || wf?.isWaterlineEmitter === true;
                const ownerId = rf?.waterlineRegionId ?? wf?.regionId;
                return isEmitter && ownerId === regionId;
            })
            .sort((a, b) => {
                const ia = a.flags?.["ionrift-resonance"]?.seedIndex ?? a.flags?.["ionrift-waterline"]?.seedIndex ?? 0;
                const ib = b.flags?.["ionrift-resonance"]?.seedIndex ?? b.flags?.["ionrift-waterline"]?.seedIndex ?? 0;
                return ia - ib;
            });

        if (!plan || !plan.enabled || !Array.isArray(plan.emitters) || plan.emitters.length === 0) {
            for (const s of existing) {
                const sid = s.id ?? s._id;
                if (sid) toDeleteSet.add(sid);
            }
            return;
        }

        // Cache resolved playable file lists per soundKey for this region
        const pathsCache = new Map();
        const getPaths = (soundKey) => {
            if (!pathsCache.has(soundKey)) {
                pathsCache.set(soundKey, this._resolvePlayablePaths(soundKey));
            }
            return pathsCache.get(soundKey);
        };

        const desired = [];
        for (const em of plan.emitters) {
            const validPaths = getPaths(em.soundKey) ?? [];
            const hasBoundAudio = validPaths.length > 0;
            const chosenPath = hasBoundAudio ? validPaths[em.seedIndex % validPaths.length] : "";
            desired.push({ em, chosenPath, validPaths, hasBoundAudio });
        }

        if (forceReseed && existing.length > 0) {
            for (const s of existing) {
                const sid = s.id ?? s._id;
                if (sid) toDeleteSet.add(sid);
            }
            for (let i = 0; i < desired.length; i++) {
                const { em, chosenPath, hasBoundAudio } = desired[i];
                const prev = existing[i] ?? null;
                const prevManaged = prev?.flags?.["ionrift-resonance"]?.managedPath !== false;
                const effectivePath = hasBoundAudio
                    ? chosenPath
                    : (!prevManaged && prev?.path ? prev.path : "");
                toCreate.push(this._buildEmitterDocumentData(regionId, em, effectivePath, i, hasBoundAudio));
            }
            return;
        }

        for (let i = 0; i < desired.length; i++) {
            const { em, chosenPath, validPaths, hasBoundAudio } = desired[i];
            const current = existing[i] ?? null;

            if (!current) {
                toCreate.push(this._buildEmitterDocumentData(regionId, em, chosenPath, i, hasBoundAudio));
                continue;
            }

            const curId = current.id ?? current._id;
            const curFlags = current.flags?.["ionrift-resonance"] ?? {};
            const targetElev = Number.isFinite(em.elevation) ? em.elevation : 0;
            const targetWalls = Boolean(em.walls);
            const wasManagedPath = curFlags.managedPath === undefined
                ? Boolean(current.path)
                : Boolean(curFlags.managedPath);

            const targetPath = hasBoundAudio
                ? chosenPath
                : (wasManagedPath ? "" : (current.path || ""));

            const needsPathUpdate = hasBoundAudio
                ? (!current.path
                    || current.path.includes(",")
                    || curFlags.soundKey !== em.soundKey
                    || (current.path !== chosenPath && !validPaths.includes(current.path))
                    || (validPaths.length > 1 && current.path !== chosenPath && curFlags.seedIndex !== i))
                : (wasManagedPath && Boolean(current.path));

            const needsPosUpdate = Math.abs((current.x ?? 0) - em.x) > 1 || Math.abs((current.y ?? 0) - em.y) > 1;
            const needsRadiusUpdate = Math.abs((Number(current.radius) || 0) - em.radius) > 0.2;
            const needsVolumeUpdate = Math.abs((Number(current.volume) ?? 0.5) - em.volume) > 0.01;
            const needsWallsUpdate = Boolean(current.walls) !== targetWalls;
            const needsElevUpdate = (Number(current.elevation) || 0) !== targetElev;
            const needsFlagUpdate = curFlags.soundKey !== em.soundKey || Boolean(curFlags.managedPath) !== hasBoundAudio;

            if (needsPathUpdate || needsPosUpdate || needsRadiusUpdate || needsVolumeUpdate || needsWallsUpdate || needsElevUpdate || needsFlagUpdate) {
                const patch = {
                    _id: curId,
                    x: em.x,
                    y: em.y,
                    radius: em.radius,
                    volume: em.volume,
                    walls: targetWalls,
                    elevation: targetElev,
                    flags: this._buildEmitterFlags(regionId, em, i, hasBoundAudio)
                };
                // Only include path when it actually changed so running WebAudio loops never restart unnecessarily
                if (needsPathUpdate || (current.path || "") !== targetPath) {
                    patch.path = targetPath;
                }
                if (Array.isArray(em.levels) && em.levels.length > 0) {
                    patch.levels = em.levels;
                }
                toUpdate.push(patch);
            }
        }

        for (let i = desired.length; i < existing.length; i++) {
            const sid = existing[i].id ?? existing[i]._id;
            if (sid) toDeleteSet.add(sid);
        }
    }

    _buildEmitterFlags(regionId, em, seedIndex, managedPath = false) {
        return {
            "ionrift-resonance": {
                isWaterlineEmitter: true,
                waterlineRegionId: regionId,
                seedIndex,
                soundKey: em.soundKey,
                profileKey: em.profileKey,
                managedPath: Boolean(managedPath)
            },
            "ionrift-waterline": {
                isWaterlineEmitter: true,
                regionId,
                seedIndex,
                soundKey: em.soundKey,
                profileKey: em.profileKey
            }
        };
    }

    _buildEmitterDocumentData(regionId, em, chosenPath, seedIndex, managedPath = Boolean(chosenPath)) {
        const doc = {
            path: chosenPath || "",
            x: em.x,
            y: em.y,
            radius: em.radius,
            easing: true,
            walls: Boolean(em.walls),
            repeat: true,
            volume: em.volume,
            elevation: Number.isFinite(em.elevation) ? em.elevation : 0,
            flags: this._buildEmitterFlags(regionId, em, seedIndex, managedPath)
        };
        if (Array.isArray(em.levels) && em.levels.length > 0) {
            doc.levels = em.levels;
        }
        return doc;
    }

    async _applyEmitterBatch(scene, { toCreate = [], toUpdate = [], toDelete = [] }) {
        const validDeletes = toDelete.filter(id => Boolean(id) && (typeof scene.sounds?.has !== "function" || scene.sounds.has(id)));
        let changed = false;

        if (validDeletes.length > 0 && typeof scene.deleteEmbeddedDocuments === "function") {
            await scene.deleteEmbeddedDocuments("AmbientSound", validDeletes);
            changed = true;
        }
        if (toUpdate.length > 0 && typeof scene.updateEmbeddedDocuments === "function") {
            await scene.updateEmbeddedDocuments("AmbientSound", toUpdate);
            changed = true;
        }
        if (toCreate.length > 0 && typeof scene.createEmbeddedDocuments === "function") {
            await scene.createEmbeddedDocuments("AmbientSound", toCreate);
            changed = true;
        }

        if (changed) {
            canvas?.perception?.update?.({ refreshSounds: true });
            canvas?.sounds?.refresh?.();
            Logger.log(`WaterlineIntegration | Synced waterbody emitters (+${toCreate.length} ~${toUpdate.length} -${validDeletes.length})`);
        }
    }

    _resolvePlayablePaths(soundKey) {
        if (!soundKey) return [];
        const resolver = this.handler?.resolver;
        if (!resolver) return [];

        const raw = typeof resolver.resolveKey === "function"
            ? resolver.resolveKey(soundKey)
            : (typeof resolver.resolveKeyDirect === "function" ? resolver.resolveKeyDirect(soundKey) : null);

        if (typeof raw !== "string" || !raw || raw === "__MUTED__") return [];

        return raw
            .split(",")
            .map(s => s.trim())
            .filter(p => Boolean(p) && (p.includes("/") || /\.(wav|mp3|ogg|flac|webm|m4a)$/i.test(p)));
    }

    _enqueueEmitterSync(fn) {
        this._emitterSyncQueue = this._emitterSyncQueue.then(fn, fn).catch(err => {
            Logger.warn("WaterlineIntegration | Emitter sync failed:", err);
        });
        return this._emitterSyncQueue;
    }

    /**
     * Handle token position updates and emit appropriate Enter / Wade / Exit cues.
     * Uses canonical document _source / change coordinates rather than tokenDoc.x/y,
     * because Foundry resets tokenDoc.x/y to the pre-move origin at updateToken time
     * to interpolate canvas movement animations.
     * @param {TokenDocument} tokenDoc
     * @param {object} change
     * @param {object} [options]
     */
    _onUpdateToken(tokenDoc, change, options = {}) {
        if (!tokenDoc?.id || !canvas?.scene) return;
        if (change.x === undefined && change.y === undefined && change.elevation === undefined) return;

        const oldPos = this._preUpdatePositions.get(tokenDoc.id) ?? this._tokenPositions.get(tokenDoc.id);
        this._preUpdatePositions.delete(tokenDoc.id);

        const newPos = this._getTokenCenter(tokenDoc, change);
        this._tokenPositions.set(tokenDoc.id, newPos);

        // Only the active GM triggers broadcast playback so all clients hear a single unified cue
        if (!game.user?.isGM) return;
        if (!oldPos) return;

        // Flying / airborne creatures, elevated tokens, hidden tokens, and noRipple tokens never interact with water bodies
        if (!this._canTokenInteractWithWater(tokenDoc, change, options)) return;
        if ((Number(oldPos.elevation) || 0) > 0 && (Number(newPos.elevation) || 0) > 0) return;

        const dx = newPos.x - oldPos.x;
        const dy = newPos.y - oldPos.y;
        const distPx = Math.hypot(dx, dy);
        const gridSize = canvas.grid?.size ?? canvas.dimensions?.size ?? 100;

        // Ignore sub-pixel jitter
        if (distPx < Math.max(4, gridSize * 0.15) && oldPos.elevation === newPos.elevation) return;

        // Ignore teleports and non-animated jumps without reading v13/v14 deprecated options.teleport
        const moveData = options?.movement?.[tokenDoc.id];
        const isV13Plus = Number(globalThis.game?.release?.generation) >= 13;
        const isTeleport = Boolean(
            moveData?.method === "teleport"
            || moveData?.waypoints?.some?.((w) => w?.action === "teleport")
            || options?.animate === false
            || (
                options
                && typeof options === "object"
                && !options.movement
                && !isV13Plus
                && Object.getOwnPropertyDescriptor(options, "teleport")?.value === true
            )
        );
        if (isTeleport || distPx > gridSize * 10) return;

        const startWet = this._isPointInWater(oldPos.x, oldPos.y, oldPos.elevation);
        const endWet = this._isPointInWater(newPos.x, newPos.y, newPos.elevation);

        let cueKey = null;
        let cueOrigin = newPos;

        if (!startWet && endWet) {
            // Stepped from dry land into water
            cueKey = SOUND_EVENTS.WATERLINE_ENTER;
            cueOrigin = newPos;
        } else if (startWet && !endWet) {
            // Stepped out of water onto dry land
            cueKey = SOUND_EVENTS.WATERLINE_EXIT;
            cueOrigin = newPos;
        } else if (startWet && endWet) {
            // Waded from one water position to another
            cueKey = SOUND_EVENTS.WATERLINE_WADE;
            cueOrigin = newPos;
        } else if (distPx > gridSize * 1.75) {
            // Multi-square drag from dry bank to dry bank across a narrow stream
            const midX = Math.round((oldPos.x + newPos.x) / 2);
            const midY = Math.round((oldPos.y + newPos.y) / 2);
            if (this._isPointInWater(midX, midY, newPos.elevation)) {
                cueKey = SOUND_EVENTS.WATERLINE_WADE;
                cueOrigin = { x: midX, y: midY };
            }
        }

        if (!cueKey) return;

        // Only debounce rapid repeats of the same cue; never suppress Enter/Exit boundary transitions
        const now = Date.now();
        const prev = this._lastStep.get(tokenDoc.id);
        if (prev && prev.key === cueKey && (now - prev.at) < WaterlineIntegration.DEBOUNCE_MS) {
            return;
        }
        this._lastStep.set(tokenDoc.id, { at: now, key: cueKey });

        this._playWaterCue(cueKey, cueOrigin);
    }

    /**
     * Play a resolved water cue with spatial origin if bound.
     * @param {string} key
     * @param {{ x: number, y: number }|undefined} origin
     */
    _playWaterCue(key, origin) {
        if (!key) return;
        const resolved = this.handler.resolver.resolveKeyDirect(key);
        if (!resolved) return;

        Logger.log(`WaterlineIntegration | Playing ${key}`, origin);
        this.handler.play(key, {
            origin: origin ? { x: origin.x, y: origin.y } : undefined
        });
    }

    /**
     * Determine whether a token is eligible to interact with water bodies.
     * Flying/airborne creatures, elevated tokens, hidden tokens, and noRipple tokens return false.
     * @param {TokenDocument|Token|object} tokenOrDoc
     * @param {object|null} [change=null]
     * @param {object|null} [options=null]
     * @returns {boolean}
     */
    _canTokenInteractWithWater(tokenOrDoc, change = null, options = null) {
        if (!tokenOrDoc) return false;
        const tokenDoc = tokenOrDoc.document ?? tokenOrDoc;

        if (tokenDoc.hidden) return false;
        if (tokenDoc.getFlag?.(WaterlineIntegration.MODULE_ID, "noRipple") || tokenDoc.flags?.[WaterlineIntegration.MODULE_ID]?.noRipple) {
            return false;
        }

        const rawElev = change?.elevation
            ?? tokenDoc._source?.elevation
            ?? tokenDoc.elevation
            ?? tokenOrDoc.elevation
            ?? 0;
        const elev = Number(rawElev) || 0;
        if (elev > 0) return false;

        const tokenId = tokenDoc.id ?? tokenDoc._id;
        const moveMethod = String(
            (tokenId && options?.movement?.[tokenId]?.method)
            || (tokenId && options?.movement?.[tokenId]?.action)
            || change?.movementAction
            || tokenDoc.movementAction
            || tokenDoc._source?.movementAction
            || ""
        ).toLowerCase();
        if (moveMethod && AIRBORNE_MOVEMENT_ACTIONS.has(moveMethod)) return false;

        const wm = game?.ionrift?.waterManager ?? globalThis.WaterManager;
        if (typeof wm?.canTokenInteractWithWater === "function") {
            if (!wm.canTokenInteractWithWater(tokenDoc, change)) return false;
        }

        const libIsFlying = game?.ionrift?.library?.isFlyingCreature;
        if (typeof libIsFlying === "function") {
            if (libIsFlying(tokenDoc, { changes: change, elevation: elev, movementAction: moveMethod })) return false;
        }

        const actor = tokenDoc.actor ?? tokenOrDoc.actor ?? null;
        if (this._isAirborneTokenOrActor(tokenDoc, actor)) return false;

        return true;
    }

    /**
     * Fallback check for airborne status effects, actor fly/hover speeds, or innate flyer classification
     * when running without WaterManager.canTokenInteractWithWater or ionrift-library.isFlyingCreature.
     * @param {TokenDocument|object} tokenDoc
     * @param {Actor|object|null} actor
     * @returns {boolean}
     */
    _isAirborneTokenOrActor(tokenDoc, actor) {
        const checkStatuses = (col) => {
            if (!col) return false;
            const iter = col instanceof Set || Array.isArray(col) ? col : null;
            if (!iter) return false;
            for (const s of iter) {
                if (typeof s === "string" && AIRBORNE_STATUS_IDS.has(s.toLowerCase())) return true;
                if (s && typeof s === "object" && AIRBORNE_STATUS_IDS.has(String(s.id ?? s.statusId ?? s.name ?? "").toLowerCase())) {
                    return true;
                }
            }
            return false;
        };

        if (checkStatuses(actor?.statuses) || checkStatuses(tokenDoc?.statuses)) return true;

        const checkEffects = (effects) => {
            const list = effects?.contents ?? (Array.isArray(effects) ? effects : null);
            if (!list) return false;
            for (const eff of list) {
                if (!eff || eff.disabled || eff.isSuppressed) continue;
                if (checkStatuses(eff.statuses)) return true;
                const statusId = String(eff.statusId ?? eff.flags?.core?.statusId ?? "").toLowerCase();
                if (statusId && AIRBORNE_STATUS_IDS.has(statusId)) return true;
                const name = String(eff.name ?? eff.label ?? "").trim().toLowerCase();
                if (AIRBORNE_STATUS_IDS.has(name)) return true;
            }
            return false;
        };
        if (checkEffects(actor?.effects) || checkEffects(tokenDoc?.effects)) return true;

        const sys = actor?.system;
        if (sys) {
            const mov = sys.attributes?.movement;
            if (mov && (Number(mov.fly) > 0 || Boolean(mov.hover))) return true;

            const otherSpeeds = sys.attributes?.speed?.otherSpeeds;
            if (Array.isArray(otherSpeeds) && otherSpeeds.some(s => String(s?.type || "").toLowerCase() === "fly" && (Number(s?.value) > 0 || Number(s?.total) > 0))) {
                return true;
            }
            const pf2eFly = sys.movement?.speeds?.fly;
            if (pf2eFly && (Number(pf2eFly.value) > 0 || Number(pf2eFly.total) > 0 || Number(pf2eFly) > 0)) return true;
            if (String(sys.attributes?.speed?.type || "").toLowerCase() === "fly") return true;

            const pf1eFly = sys.attributes?.speed?.fly;
            if (pf1eFly && (Number(pf1eFly.total) > 0 || Number(pf1eFly.base) > 0 || Number(pf1eFly) > 0)) return true;

            if (sys.movement && (Number(sys.movement.fly) > 0 || Boolean(sys.movement.hover))) return true;
            if (sys.speed && (Number(sys.speed.fly) > 0 || Boolean(sys.speed.hover))) return true;
            if (Number(sys.flyingSpeed) > 0) return true;
        }

        const creatureDetail = sys?.details?.creature?.value ?? "";
        const typeValue = typeof sys?.details?.type?.value === "string" ? sys.details.type.value : "";
        const subtypeValue = typeof sys?.details?.type?.subtype === "string" ? sys.details.type.subtype : "";
        const combinedName = `${tokenDoc?.name ?? ""} ${actor?.name ?? ""} ${creatureDetail} ${typeValue} ${subtypeValue}`.trim();

        if (FLIGHTLESS_NAME_RE.test(combinedName)) return false;
        if (sys?.attributes?.movement && Number(sys.attributes.movement.swim) > 0 && Number(sys.attributes.movement.fly ?? 0) === 0 && !sys.attributes.movement.hover) {
            return false;
        }

        if (FLYER_NAME_RE.test(combinedName)) return true;
        if (actor?.type === "character") return false;

        const rawTraits = sys?.traits?.value;
        if (Array.isArray(rawTraits) || rawTraits instanceof Set) {
            const sysTraits = new Set(Array.from(rawTraits).map(t => String(t).toLowerCase()));
            if (sysTraits.has("incorporeal")) return true;
            if (sysTraits.has("air") && (sysTraits.has("elemental") || sysTraits.has("spirit"))) return true;
        }

        const items = actor?.items?.contents ?? (Array.isArray(actor?.items) ? actor.items : null);
        if (items) {
            const mov = sys?.attributes?.movement;
            const hasExplicitGroundedWalkOnly = Boolean(mov && Number(mov.walk) > 0 && Number(mov.fly ?? 0) === 0 && !mov.hover);
            if (!hasExplicitGroundedWalkOnly) {
                for (const item of items) {
                    if (!item || NON_INNATE_ITEM_TYPES.has(String(item.type ?? "").toLowerCase())) continue;
                    if (PASSIVE_FLIGHT_ITEM_RE.test(String(item.name ?? "").trim())) return true;
                }
            }
        }

        return false;
    }

    /**
     * Test whether a canvas world point is inside an active Waterline water body.
     * Uses WaterManager.isPointInWater first, falling back to RegionDocument#testPoint
     * only if WaterManager polygons are still initializing after canvasReady.
     * @param {number} x
     * @param {number} y
     * @param {number} [elevation=0]
     * @returns {boolean}
     */
    _isPointInWater(x, y, elevation = 0) {
        const elev = Number(elevation) || 0;
        if (elev > 0) return false;

        const wm = game.ionrift?.waterManager ?? globalThis.WaterManager;
        if (typeof wm?.isPointInWater === "function") {
            if (wm.isPointInWater(x, y, elev)) return true;
            if (wm.hasActiveZones) return false;
        }

        // Synchronous fallback via scene RegionDocuments with active waterFX behaviors
        const regions = canvas?.scene?.regions;
        if (!regions) return false;
        for (const regionDoc of regions) {
            const behaviors = regionDoc.behaviors?.contents ?? regionDoc.behaviors ?? [];
            let hasWaterBehavior = false;
            for (const b of behaviors) {
                if (b?.type === `${WaterlineIntegration.MODULE_ID}.waterFX` && !b.disabled) {
                    hasWaterBehavior = true;
                    break;
                }
            }
            if (!hasWaterBehavior) continue;

            // Enforce Waterline vertical bounds (null top bound caps at 0 surface level)
            const rElev = regionDoc.elevation;
            if (typeof rElev === "number") {
                if (elev !== rElev) continue;
            } else if (rElev && typeof rElev === "object") {
                const minEl = rElev.bottom ?? -Infinity;
                const maxEl = Number.isFinite(rElev.top)
                    ? rElev.top
                    : (Number.isFinite(rElev.bottom) && rElev.bottom > 0 ? rElev.bottom : 0);
                if (elev < minEl || elev > maxEl) continue;
            }

            if (typeof regionDoc.testPoint === "function") {
                try {
                    if (regionDoc.testPoint({ x, y, elevation: elev })) return true;
                } catch { /* ignore */ }
            }
        }
        return false;
    }

    /**
     * Snapshot current canonical centers for all tokens on the active scene.
     */
    _snapshotSceneTokens() {
        this._tokenPositions.clear();
        const tokens = canvas?.scene?.tokens ?? [];
        for (const tokenDoc of tokens) {
            if (!tokenDoc?.id) continue;
            this._tokenPositions.set(tokenDoc.id, this._getTokenCenter(tokenDoc));
        }
    }

    /**
     * Compute world-space pixel center and elevation for a TokenDocument using canonical
     * _source / change coordinates (never the animated tokenDoc.x/y interpolated by Foundry).
     * @param {TokenDocument} tokenDoc
     * @param {object|null} [change=null]
     * @returns {{ x: number, y: number, elevation: number }}
     */
    _getTokenCenter(tokenDoc, change = null) {
        const gs = canvas?.dimensions?.size ?? canvas?.grid?.size ?? 100;
        const width = (change?.width !== undefined)
            ? change.width
            : (tokenDoc._source?.width ?? tokenDoc.width ?? 1);
        const height = (change?.height !== undefined)
            ? change.height
            : (tokenDoc._source?.height ?? tokenDoc.height ?? 1);
        const rawX = (change?.x !== undefined)
            ? change.x
            : (tokenDoc._source?.x ?? tokenDoc.x ?? 0);
        const rawY = (change?.y !== undefined)
            ? change.y
            : (tokenDoc._source?.y ?? tokenDoc.y ?? 0);
        const rawElev = (change?.elevation !== undefined)
            ? change.elevation
            : (tokenDoc._source?.elevation ?? tokenDoc.elevation ?? 0);
        return {
            x: Math.round(rawX + (width * gs) / 2),
            y: Math.round(rawY + (height * gs) / 2),
            elevation: rawElev
        };
    }
}
