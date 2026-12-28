import { SystemAdapter } from "../../SystemAdapter.js";
import { SOUND_EVENTS } from "../../../data/constants.js";
import { Logger } from "../../../utils/Logger.js";
import { getSubtypeVocalKey, pickBoundMonsterPainKey } from "../../../data/maps/MonsterVocalMap.js";
import { VocalLayerService } from "../../../services/playback/VocalLayerService.js";
import { originFromActor, originFromToken } from "../../../services/playback/SoundOrigin.js";
import { peekMaxImpact, consumeNextImpact, consumeMaxImpact } from "../../../services/playback/ImpactDeferralService.js";
import { ensureDiceSoNiceObserver, waitFor3dDiceSettle, composeImpactDelay } from "../../../services/playback/DiceSoNiceService.js";
import { dnd5eNativeTargetResolverMethods } from "./DnD5eNativeTargetResolver.js";



export class DnD5eAdapter extends SystemAdapter {
    static NATIVE_TRACE_PREFIX = "[Native5e]";

    _traceNative(step, detail = null) {
        if (detail === null || detail === undefined) {
            Logger.info(`${DnD5eAdapter.NATIVE_TRACE_PREFIX} ${step}`);
            return;
        }
        if (typeof detail === "string") {
            Logger.info(`${DnD5eAdapter.NATIVE_TRACE_PREFIX} ${step} | ${detail}`);
            return;
        }
        try {
            Logger.info(`${DnD5eAdapter.NATIVE_TRACE_PREFIX} ${step} | ${JSON.stringify(detail)}`);
        } catch {
            Logger.info(`${DnD5eAdapter.NATIVE_TRACE_PREFIX} ${step} | (detail not serializable)`);
        }
    }

    _summarizeToken(token) {
        if (!token) return null;
        return {
            id: token.id ?? token.document?.id ?? null,
            name: token.name ?? token.document?.name ?? null,
            actor: token.actor?.name ?? null,
            actorUuid: token.actor?.uuid ?? null,
            actorType: token.actor?.type ?? null
        };
    }

    _summarizeItem(item) {
        if (!item) return null;
        return { id: item.id ?? null, name: item.name ?? null, type: item.type ?? null };
    }

    _summarizeActivity(activity) {
        if (!activity) return null;
        return {
            uuid: activity.uuid ?? null,
            type: activity.type ?? null,
            item: this._summarizeItem(activity.item)
        };
    }

    _summarizeRoll(roll) {
        if (!roll) return null;
        return {
            total: roll.total ?? null,
            formula: roll.formula ?? null,
            isCritical: roll.isCritical ?? false,
            isFumble: roll.isFumble ?? false,
            rollTargetAc: roll.options?.target ?? null,
            damageType: roll.options?.type ?? null
        };
    }

    _playTraced(key, delay, reason) {
        const resolved = this.handler?.resolver?.resolveKey(key);
        const orch = this.handler?.orchestrator;
        const category = orch?.getCategory?.(key) ?? null;
        this._traceNative("play.request", {
            reason,
            key,
            delayMs: typeof delay === "number" ? delay : (delay?.delay ?? 0),
            resolved: resolved ?? null,
            orchestratorCategory: category
        });
        if (!resolved && /^[A-Z][A-Z0-9_]+$/.test(key)) {
            Logger.warn(`${DnD5eAdapter.NATIVE_TRACE_PREFIX} play blocked? semantic key has no binding: ${key} (${reason})`);
        }
        this.play(key, delay);
    }

    _spellPlaces(actor) {
        const caster = originFromActor(actor);
        const target = originFromToken(game.user?.targets?.first?.());
        return { caster, burst: target || caster };
    }

    validateSchema() {
        const issues = [];
        let actor = game.actors.find(a => a.type === "character" || a.type === "npc");

        if (!actor) {
            try {
                Logger.log("No World Actors found. Creating Synthetic Actor for Schema Check.");
                actor = new Actor({ name: "Schema Validator", type: "character" });
            } catch (e) {
                return ["Critical: Could not create test Actor for validation."];
            }
        }

        const data = actor;
        const checks = [
            { path: "system.attributes.hp.value", desc: "HP (Current)" },
            { path: "system.attributes.hp.max", desc: "HP (Max)" },
        ];

        for (const check of checks) {
            const val = foundry.utils.getProperty(data, check.path);
            if (val === undefined) {
                issues.push(`${check.desc} missing at '${check.path}'`);
            }
        }

        return issues;
    }

    _isMidiWorkflowActive() {
        if (!game.modules?.get?.("midi-qol")?.active) return false;
        try {
            const enableWorkflow = game.settings?.get?.("midi-qol", "EnableWorkflow");
            if (enableWorkflow === false) return false;
            const replaceActivities = game.settings?.get?.("midi-qol", "ReplaceDefaultActivities");
            if (replaceActivities === false) return false;
        } catch {
            // Unregistered settings in lightweight environments default to active workflow
        }
        return true;
    }

    _isMidiAutoCheckHitEnabled() {
        try {
            const cfg = globalThis.MidiQOL?.configSettings?.()
                ?? globalThis.MidiQOL?.currentConfigSettings
                ?? game.settings?.get?.("midi-qol", "ConfigSettings");
            if (cfg && typeof cfg === "object" && "autoCheckHit" in cfg) {
                return Boolean(cfg.autoCheckHit && cfg.autoCheckHit !== "none");
            }
        } catch {
            // Ignore missing setting lookups
        }
        return true;
    }

    /**
     * When Midi-QOL is installed with autoCheckHit === "none" (its out-of-the-box default),
     * Midi-QOL leaves workflow.hitTargets empty even on landed strikes. Evaluate single-target
     * AC directly so hits don't play false Miss stingers or skip damage vocals.
     *
     * @returns {"fumble"|"hit"|"miss"|"unknown"}
     */
    _evaluateUncheckedMidiOutcome(workflow) {
        if (workflow?.isFumble) return "fumble";
        if (workflow?.isCritical) return "hit";

        const targets = workflow?.targets?.size
            ? Array.from(workflow.targets)
            : Array.from(globalThis.game?.user?.targets ?? []);
        const total = workflow?.attackTotal ?? workflow?.attackRoll?.total ?? null;

        if (targets.length === 1 && typeof total === "number" && Number.isFinite(total)) {
            const tok = targets[0];
            const hasTotalCover = tok?.actor?.statuses?.has?.("coverTotal") ?? false;
            const rawAc = hasTotalCover
                ? null
                : (tok?.actor?.system?.attributes?.ac?.value ?? workflow?.attackRoll?.options?.target ?? null);
            if (rawAc !== null && rawAc !== undefined && rawAc !== "" && typeof rawAc !== "boolean" && Number.isFinite(Number(rawAc))) {
                return total < Number(rawAc) ? "miss" : "hit";
            }
        }
        return "unknown";
    }

    registerHooks() {
        Logger.log("DnD5e Adapter Active");
        ensureDiceSoNiceObserver();

        // Phase 1: Weapon/cast sound fires after the player confirms the dialog
        // dnd5e.postUseActivity fires AFTER confirmation dialog + activity processing
        Hooks.on("dnd5e.postUseActivity", (activity, config, results) => {
            const item = activity?.item;
            if (!this._isMidiWorkflowActive()) {
                this._traceNative("hook.postUseActivity", {
                    activity: this._summarizeActivity(activity),
                    item: this._summarizeItem(item),
                    userTargetCount: game.user?.targets?.size ?? 0
                });
                this._cacheNativeAttackContext(item, activity);
            }
            if (item) this.handleWeaponSound(item, activity);
        });

        // Post-application HP damage fallback: covers untargeted rolls + chat-card Apply,
        // Token HUD HP edits, Actor Sheet HP edits to 0, and environmental/trap damage.
        // Roll-triggered vocals record a per-actor credit so targeted rolls never double-fire.
        Hooks.on("dnd5e.preApplyDamage", (actor, amount) => {
            this._stashPreApplyDamageContext(actor, amount);
        });
        Hooks.on("dnd5e.damageActor", (actor, changes) => {
            if (!game.user?.isGM) return;
            const loss = -(changes?.total ?? 0);
            this._handleAppliedActorDamage(actor, loss, "dnd5e.damageActor");
        });
        Hooks.on("dnd5e.applyDamage", (actor, amount) => {
            if (!game.user?.isGM) return;
            this._handleAppliedActorDamage(actor, amount, "dnd5e.applyDamage");
        });

        if (game.modules.get("midi-qol")?.active) {
            Logger.log("Hooking into Midi-QOL...");
            Logger.info(`${DnD5eAdapter.NATIVE_TRACE_PREFIX} Midi-QOL active. Workflow hooks bound (native V2 fallback armed if EnableWorkflow is off).`);

            // Phase 2: Result stinger fires after the attack roll resolves
            Hooks.on("midi-qol.AttackRollComplete", (workflow) => {
                if (!this._isMidiWorkflowActive()) return;
                this.handleAttackResult(workflow);
            });

            // Phase 3: Damage sounds fire after the damage roll
            Hooks.on("midi-qol.DamageRollComplete", (workflow) => {
                if (!this._isMidiWorkflowActive()) return;
                this.handleDamage(workflow);
            });
        } else {
            Logger.log("Midi-QOL inactive. Using native dnd5e hooks.");
            Logger.info(`${DnD5eAdapter.NATIVE_TRACE_PREFIX} Native combat trace ON. Filter console on "Native5e". Verbose logs: game.settings.set("ionrift-resonance", "debug", true)`);
        }

        // Native V2 hooks stay armed behind _isMidiWorkflowActive() so clients with
        // Midi-QOL installed but EnableWorkflow / ReplaceDefaultActivities turned off still get full audio.
        Hooks.on("dnd5e.rollAttackV2", (roll, data) => {
            if (this._isMidiWorkflowActive()) return;
            let item = data?.subject?.item ?? data?.subject ?? data?.item;
            if (item?.item) item = item.item;
            this._traceNative("hook.rollAttackV2", {
                item: this._summarizeItem(item),
                activity: this._summarizeActivity(data?.subject),
                rollCount: Array.isArray(roll) ? roll.length : (roll ? 1 : 0),
                firstRoll: this._summarizeRoll(Array.isArray(roll) ? roll[0] : roll),
                userTargetCount: game.user?.targets?.size ?? 0
            });
            this._cacheNativeAttackContext(item, data?.subject, { preserveSameActivityTargets: true });
            this.handleNativeAttack(item, roll, data?.subject);
        });

        Hooks.on("dnd5e.rollDamageV2", (rolls, data) => {
            if (this._isMidiWorkflowActive()) return;
            const rollArray = Array.isArray(rolls) ? rolls : (rolls ? [rolls] : []);
            this._traceNative("hook.rollDamageV2", {
                activity: this._summarizeActivity(data?.subject),
                item: this._summarizeItem(data?.subject?.item),
                rollCount: rollArray.length,
                rolls: rollArray.map(r => this._summarizeRoll(r)),
                userTargetCount: game.user?.targets?.size ?? 0,
                cachePresent: Boolean(this._cachedNativeAttackContext)
            });
            this.handleNativeDamage(rolls, data?.subject);
        });
    }

    // Phase 1: Weapon swing - fires BEFORE dice roll (the "ask")
    handleWeaponSound(item, activity) {
        // Skip non-combat items unless they have an explicit sound binding
        if (item.type !== "weapon" && item.type !== "spell") {
            const hasBinding = item.getFlag("ionrift-resonance", "sound_attack");
            if (!hasBinding) {
                Logger.log(`5e Weapon Sound: Skipping ${item.name} (${item.type}) - no binding`);
                return;
            }
        }

        // Skip utility spells that have no attack or save action type.
        // Spells like Fly, Haste, and Mage Armor fire postUseActivity but are not
        // combat sounds - they would otherwise fall through to CORE_WHOOSH.
        if (item.type === "spell") {
            const actionType = activity?.actionType ?? item.system?.actionType ?? "";
            const hasCombatAction = ["mwak", "rwak", "msak", "rsak", "save", "heal", "abil"].includes(actionType);
            const hasExplicitBinding = item.getFlag("ionrift-resonance", "sound_attack");
            if (!hasCombatAction && !hasExplicitBinding) {
                Logger.log(`5e Weapon Sound: Skipping utility spell ${item.name} (actionType: '${actionType}')`);
                return;
            }
        }

        Logger.log(`5e Weapon Sound: ${item.name} (${item.type})`);
        const actor = item.actor || activity?.actor;

        // Stash the activity on the item so SoundResolver._buildSpellContext()
        // can read the accurate actionType from the hook context when classifying
        // the spell's delivery method (touch vs ranged vs save).
        if (item.type === "spell" && activity) item._currentActivity = activity;
        const soundKey = this.handler.pickSound(item, actor?.name, actor);
        if (item.type === "spell") delete item._currentActivity;

        // For spells: three-way routing depending on whether a pack has declared
        // a monster spell attack binding for this actor's creature type.
        if (item.type === "spell") {
            const resolver = this.handler?.resolver;
            const overrideSpellEffect = resolver?._lastSpellAttackOverride ?? false;
            const hasMonsterSpellVocal = overrideSpellEffect !== undefined
                && resolver?._lastSpellAttackOverride !== null;
            const schoolKey = item.system?.school ? this._getSchoolKey(item.system.school) : null;
            const effectKey = schoolKey ?? SOUND_EVENTS.ASK_GENERIC_MAGIC;
            const orch = this.handler?.orchestrator;

            // Spell Vocal Layer: play incantation lead-in and get the delay to
            // shift the effect sound. Returns 0 (no-op) when disabled or unbound.
            const vocalDelay = VocalLayerService.shouldTrigger(item)
                ? VocalLayerService.playAndGetDelay(this.handler, item)
                : 0;

            const { caster, burst } = this._spellPlaces(actor);
            if (overrideSpellEffect) {
                // Exclusive: monster spell vocal replaces the spell effect entirely.
                // e.g. lich Vampiric Touch. The creature is the effect at touch range.
                Logger.log(`5e Weapon Sound: monster spell override, ${soundKey} only (no effect sound)`);
                this.handler.playItemSound(soundKey, item, vocalDelay, 5000, caster);

            } else if (soundKey && soundKey !== effectKey
                       && resolver?.resolveKey(soundKey)) {
                // Additive: a monster spell vocal resolved AND override=false.
                // Play the monster vocal, then the spell effect sound with a stagger.
                // e.g. lich Fireball: incantation vocalization, then the fireball.
                const effectDelay = (orch?.getNamedOffset?.("MONSTER_SPELL_EFFECT_DELAY") ?? 250) + vocalDelay;
                Logger.log(`5e Weapon Sound: monster spell vocal ${soundKey} + effect ${effectKey} (+${effectDelay}ms)`);
                this.handler.playItemSound(soundKey, item, vocalDelay, 5000, caster);
                this.handler.playItemSound(effectKey, item, effectDelay, 5000, burst);

            } else {
                // Standard: no monster spell binding. Normal spell school flow.
                if (schoolKey) {
                    Logger.log(`5e Weapon Sound: spell school ${item.system.school}, ${schoolKey} (vocalDelay: ${vocalDelay}ms)`);
                } else {
                    Logger.log(`5e Weapon Sound: no school key for ${item.name}, falling back to ASK_GENERIC_MAGIC (vocalDelay: ${vocalDelay}ms)`);
                }
                this.handler.playItemSoundWithFallback(soundKey, effectKey, item, vocalDelay, burst);
            }
            return;
        }

        this.handler.playItemSound(soundKey, item);
    }

    _getSchoolKey(school) {
        const norm = game.ionrift?.library?.normalizeSpellSchool?.(school);
        if (norm) return `SCHOOL_${norm.toUpperCase()}`;

        // Fallback if library not available
        const schoolMap = {
            evo:  "SCHOOL_EVOCATION",
            evoc: "SCHOOL_EVOCATION",
            nec:  "SCHOOL_NECROMANCY",
            abj:  "SCHOOL_ABJURATION",
            div:  "SCHOOL_DIVINATION",
            con:  "SCHOOL_CONJURATION",
            enc:  "SCHOOL_ENCHANTMENT",
            ill:  "SCHOOL_ILLUSION",
            tra:  "SCHOOL_TRANSMUTATION",
            trs:  "SCHOOL_TRANSMUTATION"
        };
        return schoolMap[school] ?? null;
    }

    handleAttackResult(workflow) {
        const item = workflow.item;
        if (!item) return;

        const orch = this.handler?.orchestrator;

        Logger.log(`5e Attack Result: ${item.name} - hitTargets: ${workflow.hitTargets.size}, crit: ${workflow.isCritical}, fumble: ${workflow.isFumble}`);

        const missSubject = workflow.targets?.first?.() || null;
        const isFumble = Boolean(workflow.isFumble);
        const isCritical = Boolean(workflow.isCritical);
        const hitCount = (workflow.hitTargets?.size ?? 0) + (workflow.hitTargetsEC?.size ?? 0);
        const autoCheckHit = this._isMidiAutoCheckHitEnabled();
        const isKnownMiss = autoCheckHit
            ? (hitCount === 0)
            : (this._evaluateUncheckedMidiOutcome(workflow) === "miss");
        const critTargets = workflow.hitTargets?.size
            ? Array.from(workflow.hitTargets)
            : Array.from(workflow.targets ?? []);
        const settleGraceMs = orch?.getNamedOffset?.("DICE_SETTLE_GRACE") ?? 100;

        if (isFumble) {
            const rawImpact = consumeNextImpact(missSubject);
            const fumbleDelayBase = orch?.getNamedOffset("FUMBLE_MISS_DELAY") ?? 200;
            const missOverride = this._getItemMissOverride(item);
            const missKey = this._getMissKey(item);
            waitFor3dDiceSettle(({ waitedMs, had3dDice, settleGraceMs: grace }) => {
                const { impactDelayMs } = composeImpactDelay({
                    impactDelayMs: rawImpact.impactDelayMs,
                    waitedMs,
                    had3dDice,
                    settleGraceMs: grace
                });
                const fumbleStart = had3dDice ? grace : 0;
                this.play(SOUND_EVENTS.ROLL_FUMBLE, fumbleStart);
                const fumbleDelay = Math.max(fumbleStart + fumbleDelayBase, impactDelayMs);
                if (missOverride === null) {
                    Logger.log(`DnD5e | Fumble miss muted for ${item.name}`);
                } else if (missOverride) {
                    Logger.log(`DnD5e | Fumble miss item override: ${missOverride}`);
                    this.playAt(missOverride, missSubject, fumbleDelay);
                } else {
                    this.playAt(missKey, missSubject, fumbleDelay);
                }
            }, { settleGraceMs });
        } else if (isCritical) {
            // Nat 20: peek impact ETA without consuming so handleDamage still consumes it
            const rawImpact = peekMaxImpact(critTargets);
            const critOffset = orch?.getNamedOffset("CRIT_DECORATION_DELAY") ?? 300;
            waitFor3dDiceSettle(({ waitedMs, had3dDice, settleGraceMs: grace }) => {
                const { impactDelayMs } = composeImpactDelay({
                    impactDelayMs: rawImpact.impactDelayMs,
                    waitedMs,
                    had3dDice,
                    settleGraceMs: grace
                });
                this.play(SOUND_EVENTS.ROLL_CRIT, impactDelayMs);
                this.play(SOUND_EVENTS.CRIT_DECORATION, critOffset + impactDelayMs);
            }, { settleGraceMs });
        } else if (isKnownMiss) {
            const rawImpact = consumeNextImpact(missSubject);
            const missOverride = this._getItemMissOverride(item);
            const missKey = this._getMissKey(item);
            waitFor3dDiceSettle(({ waitedMs, had3dDice, settleGraceMs: grace }) => {
                const { impactDelayMs } = composeImpactDelay({
                    impactDelayMs: rawImpact.impactDelayMs,
                    waitedMs,
                    had3dDice,
                    settleGraceMs: grace
                });
                if (missOverride === null) {
                    Logger.log(`DnD5e | Miss muted for ${item.name}`);
                } else if (missOverride) {
                    Logger.log(`DnD5e | Miss item override: ${missOverride}`);
                    this.playAt(missOverride, missSubject, impactDelayMs);
                } else {
                    Logger.log(`DnD5e | Miss type: ${missKey}`);
                    this.playAt(missKey, missSubject, impactDelayMs);
                }
            }, { settleGraceMs });
        }
        // Normal hits: damage hook handles CORE_HIT + pain/death
    }

    _getMissKey(item) {
        if (item.type === "spell") return SOUND_EVENTS.CORE_MISS_MAGIC;

        if (item.type === "weapon") {
            const searchParts = [
                item.system?.type?.baseItem,
                item.system?.identifier,
                item.system?.slug,
                item.system?.weaponType,
                item.system?.actionType,
                item.name
            ].filter(Boolean).map(s => String(s).toLowerCase());
            const lower = searchParts.join(" ");

            const isRanged = lower.includes("bow") || lower.includes("crossbow")
                || lower.includes("sling") || lower.includes("javelin")
                || lower.includes("dart") || lower.includes("gun")
                || item.system?.actionType === "rwak"
                || item.system?.weaponType === "simpleR"
                || item.system?.weaponType === "martialR"
                || item.system?.range?.long > 0;
            if (isRanged) return SOUND_EVENTS.CORE_MISS_RANGED;
        }

        return SOUND_EVENTS.MISS;
    }

    /**
     * Check item flags for a per-item miss sound override.
     * @returns {string|null|undefined} Override path, null if muted, undefined if no override.
     */
    _getItemMissOverride(item) {
        const val = item?.getFlag?.("ionrift-resonance", "sound_miss");
        if (val === "__MUTED__") return null;
        return val || undefined;
    }

    /**
     * Check item flags for a per-item hit/impact sound override.
     * @returns {string|null|undefined} Override path, null if muted, undefined if no override.
     */
    _getItemHitOverride(item) {
        const val = item?.getFlag?.("ionrift-resonance", "sound_hit");
        if (val === "__MUTED__") return null;
        return val || undefined;
    }

    handleDamage(workflow) {
        // Deduplicate: Midi-QOL may fire DamageRollComplete multiple times per workflow
        const wfId = workflow.id ?? workflow.uuid ?? workflow.itemCardId;
        if (wfId && this._lastDamageWorkflowId === wfId) {
            Logger.log(`DnD5e | Duplicate DamageRollComplete for workflow ${wfId}, skipping`);
            return;
        }
        if (wfId) this._lastDamageWorkflowId = wfId;

        Logger.log(`5e Damage: hitTargets=${workflow.hitTargets?.size}, targets=${workflow.targets?.size}, saves=${workflow.saves?.size}`);

        // Skip non-harmful items (potions, healing spells, utility consumables)
        const item = workflow.item;
        if (item?.type === "consumable") {
            Logger.log(`DnD5e | Skipping damage sounds for consumable: ${item.name}`);
            return;
        }

        // Check for healing damage types - healing is not damage
        const isHealing = workflow.defaultDamageType === "healing"
            || workflow.defaultDamageType === "temphp"
            || workflow.damageDetail?.every(d => d.type === "healing" || d.type === "temphp");
        if (isHealing) {
            Logger.log(`DnD5e | Skipping damage sounds - healing effect`);
            return;
        }

        // Midi-QOL provides damage totals on the workflow
        const totalDamage = workflow.damageTotal
            ?? workflow.damageDetail?.reduce((sum, d) => sum + (d.damage || 0), 0)
            ?? 0;

        if (workflow.isFumble) {
            Logger.log("DnD5e | Fumble workflow - skipping damage sounds");
            return;
        }

        // AoE mitigation constants
        const MAX_TARGETS = 20;       // Hard cap - never process more than this

        // Build complete target set: hitTargets (failed saves) + hitTargetsEC + saves (made saves, half dmg)
        // For save-based AoE, workflow.targets has the full scope
        const targetSet = new Set();
        if (workflow.hitTargets) for (const t of workflow.hitTargets) targetSet.add(t);
        if (workflow.hitTargetsEC) for (const t of workflow.hitTargetsEC) targetSet.add(t);
        if (workflow.saves) for (const t of workflow.saves) targetSet.add(t);

        const autoCheckHit = this._isMidiAutoCheckHitEnabled();
        const workflowTargetCount = workflow.targets?.size ?? 0;

        if (targetSet.size === 0) {
            if (autoCheckHit) {
                // Midi-QOL checked hits against targeted creature(s) and nobody was hit -> suppress damage audio
                if (workflowTargetCount > 0) {
                    Logger.log("DnD5e | No hit targets and no saves - skipping damage sounds (miss/fumble)");
                    return;
                }
                // Nobody was targeted on the roll -> fall through with allTargets=[] for generic CORE_HIT
            } else {
                // Unconfigured Midi-QOL (autoCheckHit === "none") never populates hitTargets on weapon attacks
                const uncheckedOutcome = this._evaluateUncheckedMidiOutcome(workflow);
                if (uncheckedOutcome === "miss") {
                    Logger.log("DnD5e | Unconfigured Midi-QOL attack missed target AC - skipping damage sounds");
                    return;
                }
                const fallbackTargets = workflowTargetCount > 0
                    ? workflow.targets
                    : (globalThis.game?.user?.targets ?? []);
                for (const t of fallbackTargets) targetSet.add(t);
            }
        }

        // Use workflow.targets (full AoE scope) for threshold detection if available
        const scopeSize = workflowTargetCount || targetSet.size;
        const allTargets = [...targetSet].slice(0, MAX_TARGETS);

        this._processDamageTargets(allTargets, totalDamage, item, scopeSize, "DnD5e");
    }

    /**
     * Shared impact + vocal routing for Midi-QOL and native damage rolls.
     */
    _processDamageTargets(allTargets, totalDamage, item, scopeSize, logPrefix = "DnD5e", trace = false) {
        const AOE_THRESHOLD = 3;
        const MAX_AOE_VOCALS = 5;

        const orch = this.handler?.orchestrator;
        const VOCAL_STAGGER = orch?.getNamedOffset("VOCAL_STAGGER") ?? 400;
        const AOE_VOCAL_MAX = orch?.getNamedOffset("AOE_VOCAL_MAX") ?? 400;
        const SPELL_BONUS = (item?.type === "spell") ? (orch?.getNamedOffset("SPELL_AUDIO_BONUS") ?? 150) : 0;
        const settleGraceMs = orch?.getNamedOffset?.("DICE_SETTLE_GRACE") ?? 100;
        const isAoE = scopeSize > AOE_THRESHOLD;
        const emit = (key, delay, reason, subject, spatialKey) => {
            const options = {
                delay,
                origin: originFromToken(subject) || originFromActor(subject)
            };
            if (spatialKey) options.spatialKey = spatialKey;
            if (trace) this._playTraced(key, options, reason);
            else this.play(key, options);
        };

        // Item-level hit/impact override (resolved once, used in all branches)
        const hitOverride = this._getItemHitOverride(item);
        const hitMuted = hitOverride === null;
        const emitHit = (delay, reason, subject) => {
            if (hitMuted) {
                Logger.log(`${logPrefix} | Hit impact muted for ${item?.name} (${reason})`);
            } else if (hitOverride) {
                Logger.log(`${logPrefix} | Hit impact item override: ${hitOverride} (${reason})`);
                emit(hitOverride, delay, reason, subject, SOUND_EVENTS.BLOODY_HIT);
            } else {
                emit(SOUND_EVENTS.BLOODY_HIT, delay, reason, subject);
            }
        };

        if (trace) {
            this._traceNative("damage.process", {
                scopeSize,
                targetCount: allTargets.length,
                totalDamage,
                isAoE,
                vocalStaggerMs: VOCAL_STAGGER + SPELL_BONUS,
                targets: allTargets.map(t => this._summarizeToken(t))
            });
        }

        Logger.log(`${logPrefix} | Damage scope: ${scopeSize} total targets, ${allTargets.length} to process, AoE=${isAoE}`);

        if (isAoE) {
            Logger.log(`${logPrefix} | AoE detected. Playing single hit + up to ${MAX_AOE_VOCALS} vocals.`);
            const rawImpact = consumeMaxImpact(allTargets);

            // Snapshot HP/death assessments synchronously before waiting for 3D dice so
            // delayed damage application cannot double-subtract HP.
            const vocalCandidates = [];
            for (const token of allTargets) {
                const actor = token.actor;
                if (!actor) continue;
                this._recordRollVocalCredit(actor);
                vocalCandidates.push({ actor, ...this._assessDamageTarget(actor, totalDamage) });
            }
            const firstTarget = allTargets[0];

            waitFor3dDiceSettle(({ waitedMs, had3dDice, settleGraceMs: grace }) => {
                const { impactDelayMs, finishDelayMs } = composeImpactDelay({
                    impactDelayMs: rawImpact.impactDelayMs,
                    finishDelayMs: rawImpact.finishDelayMs,
                    waitedMs,
                    had3dDice,
                    settleGraceMs: grace
                });
                emitHit(impactDelayMs, "aoe-impact", firstTarget);

                const vocalFloor = finishDelayMs > 0 ? Math.max(impactDelayMs, finishDelayMs + 80) : impactDelayMs;
                const shuffled = vocalCandidates.sort(() => Math.random() - 0.5);
                shuffled.slice(0, MAX_AOE_VOCALS).forEach((target) => {
                    const stagger = vocalFloor + Math.floor(Math.random() * AOE_VOCAL_MAX) + SPELL_BONUS;
                    this._playVocalForTarget(target.actor, target.isPC, target.isDead, stagger, trace);
                });
            }, { settleGraceMs });
            return;
        }

        if (allTargets.length === 0) {
            waitFor3dDiceSettle(({ had3dDice, settleGraceMs: grace }) => {
                if (trace) this._traceNative("damage.noTargets", "playing generic CORE_HIT only; no pain/death vocals");
                Logger.log(`${logPrefix} | No targets resolved, playing generic hit impact`);
                emitHit(had3dDice ? grace : 0, "generic-impact-no-targets");
            }, { settleGraceMs });
            return;
        }

        // Snapshot target assessments and impact ETAs synchronously before any 3D dice wait.
        const preparedTargets = [];
        for (const token of allTargets) {
            const actor = token.actor;
            if (!actor) {
                Logger.log(`${logPrefix} | No actor for token, skipping`);
                if (trace) this._traceNative("damage.skipToken", { reason: "no actor on token", token: this._summarizeToken(token) });
                continue;
            }

            const assessment = this._assessDamageTarget(actor, totalDamage);
            const { isDead, isPC, currentHp, maxHp, estimatedHp } = assessment;
            Logger.log(`${logPrefix} | ${actor.name} HP: ${currentHp}/${maxHp} -> est. ${estimatedHp} after ${totalDamage} dmg (PC: ${isPC})`);
            if (trace) {
                this._traceNative("damage.target", {
                    actor: actor.name,
                    isPC,
                    isDead,
                    currentHp,
                    maxHp,
                    estimatedHp,
                    totalDamage
                });
            }

            this._recordRollVocalCredit(actor);
            preparedTargets.push({ token, actor, ...assessment, rawImpact: consumeNextImpact(token) });
        }

        if (preparedTargets.length === 0) return;

        waitFor3dDiceSettle(({ waitedMs, had3dDice, settleGraceMs: grace }) => {
            for (const entry of preparedTargets) {
                const { impactDelayMs, finishDelayMs } = composeImpactDelay({
                    impactDelayMs: entry.rawImpact.impactDelayMs,
                    finishDelayMs: entry.rawImpact.finishDelayMs,
                    waitedMs,
                    had3dDice,
                    settleGraceMs: grace
                });
                emitHit(impactDelayMs, `impact-${entry.actor.name}`, entry.token);
                const baseVocalDelay = impactDelayMs + VOCAL_STAGGER + SPELL_BONUS;
                const vocalDelay = finishDelayMs > 0 ? Math.max(baseVocalDelay, finishDelayMs + 120) : baseVocalDelay;
                this._playVocalForTarget(entry.actor, entry.isPC, entry.isDead, vocalDelay, trace);
            }
        }, { settleGraceMs });
    }

    _actorVocalKey(actor) {
        return actor?.uuid ?? actor?.id ?? null;
    }

    _recordRollVocalCredit(actor, ttlMs = 30000) {
        const key = this._actorVocalKey(actor);
        if (!key) return;
        this._rollVocalCredits ??= new Map();
        const now = Date.now();
        const active = (this._rollVocalCredits.get(key) ?? []).filter((exp) => exp > now);
        active.push(now + ttlMs);
        this._rollVocalCredits.set(key, active);
    }

    _consumeRollVocalCredit(actor) {
        const key = this._actorVocalKey(actor);
        if (!key || !this._rollVocalCredits?.has(key)) return false;
        const now = Date.now();
        const active = (this._rollVocalCredits.get(key) ?? []).filter((exp) => exp > now);
        if (active.length === 0) {
            this._rollVocalCredits.delete(key);
            return false;
        }
        active.shift();
        if (active.length > 0) this._rollVocalCredits.set(key, active);
        else this._rollVocalCredits.delete(key);
        return true;
    }

    _stashPreApplyDamageContext(actor, amount) {
        const numericAmount = Number(amount);
        if (!actor || !Number.isFinite(numericAmount) || numericAmount <= 0) return;
        const key = this._actorVocalKey(actor);
        if (!key) return;
        this._preApplySnapshot ??= new Map();
        this._preApplySnapshot.set(key, {
            oldHp: actor.system?.attributes?.hp?.value ?? 0,
            amount: numericAmount,
            handled: false,
            at: Date.now()
        });
    }

    _handleAppliedActorDamage(actor, amount, source) {
        const numericAmount = Number(amount);
        if (!actor || !Number.isFinite(numericAmount) || numericAmount <= 0) return;

        const key = this._actorVocalKey(actor);
        const now = Date.now();
        const snap = key ? this._preApplySnapshot?.get(key) : null;
        const freshSnap = snap && (now - snap.at) < 5000 ? snap : null;

        // Actor5e.applyDamage triggers dnd5e.damageActor (inside this.update) and then
        // dnd5e.applyDamage right afterwards. Handle once per application.
        if (source === "dnd5e.applyDamage" && freshSnap?.handled) {
            this._preApplySnapshot.delete(key);
            return;
        }
        if (freshSnap) {
            freshSnap.handled = true;
            if (source === "dnd5e.applyDamage") {
                this._preApplySnapshot.delete(key);
            }
        }

        const trace = !game.modules.get("midi-qol")?.active;

        if (this._consumeRollVocalCredit(actor)) {
            if (trace) {
                this._traceNative("damage.appliedSkip", {
                    actor: actor.name,
                    amount: numericAmount,
                    source,
                    reason: "vocal already triggered on targeted damage roll"
                });
            }
            return;
        }

        const hp = actor.system?.attributes?.hp;
        const isPC = actor.type === "character";
        const currentHp = hp?.value ?? 0;
        const maxHp = hp?.max ?? 1;

        let isDead;
        if (isPC) {
            if (freshSnap) {
                const estimatedHp = freshSnap.oldHp - freshSnap.amount;
                const overflow = Math.abs(Math.min(0, estimatedHp));
                isDead = overflow >= maxHp;
            } else {
                isDead = false;
            }
        } else {
            isDead = currentHp <= 0;
        }

        if (trace) {
            this._traceNative("damage.appliedVocal", {
                actor: actor.name,
                source,
                amount: numericAmount,
                currentHp,
                maxHp,
                isPC,
                isDead
            });
        }
        this._playVocalForTarget(actor, isPC, isDead, 0, trace);
    }

    _assessDamageTarget(actor, totalDamage) {
        const hp = actor.system?.attributes?.hp;
        const isPC = actor.type === "character";
        const currentHp = hp?.value ?? 0;
        const maxHp = hp?.max ?? 1;
        const estimatedHp = currentHp - totalDamage;

        let isDead;
        if (isPC) {
            const overflow = Math.abs(Math.min(0, estimatedHp));
            isDead = overflow >= maxHp;
            Logger.log(`DnD5e | PC death check: overflow ${overflow} vs maxHP ${maxHp} -> ${isDead ? "INSTANT DEATH" : "unconscious/pain"}`);
        } else {
            isDead = estimatedHp <= 0;
        }

        return { isDead, isPC, currentHp, maxHp, estimatedHp };
    }

    /**
     * Play the appropriate pain or death vocal for a single target.
     */
    _playVocalForTarget(actor, isPC, isDead, delay, trace = false) {
        const vocalKey = (kind) => (isPC
            ? this.handler.getPCSound(actor, kind)
            : (kind === "DEATH" ? SOUND_EVENTS.CORE_MONSTER_DEATH : SOUND_EVENTS.CORE_MONSTER_PAIN));
        const placedFor = (kind) => ({ delay, origin: originFromActor(actor), spatialKey: vocalKey(kind) });
        const emit = (key, reason, kind) => {
            const placed = placedFor(kind);
            if (trace) this._playTraced(key, placed, reason);
            else this.play(key, placed);
        };
        const emitRaw = (key, reason, kind) => {
            const placed = placedFor(kind);
            if (trace) this._playTraced(key, placed, reason);
            else this.handler.play(key, placed);
        };

        if (isDead) {
            Logger.log(`DnD5e | ${actor.name} killed! Playing death sound`);
            const deathOverride = actor.getFlag("ionrift-resonance", "sound_death");
            if (trace) this._traceNative("vocal.death", { actor: actor.name, override: deathOverride ?? null, isPC });
            if (deathOverride) {
                emitRaw(deathOverride, `death-override-${actor.name}`, "DEATH");
            } else if (isPC) {
                emit(this.handler.getPCSound(actor, "DEATH"), `pc-death-${actor.name}`, "DEATH");
            } else {
                const deathSound = this.handler?.resolver?.resolveNpcVocal?.(actor, "DEATH")
                    ?? SOUND_EVENTS.CORE_MONSTER_DEATH;
                emit(deathSound, `monster-death-${actor.name}`, "DEATH");
            }
        } else {
            Logger.log(`DnD5e | ${actor.name} took damage, playing pain`);
            const painOverride = actor.getFlag("ionrift-resonance", "sound_pain");
            if (trace) this._traceNative("vocal.pain", { actor: actor.name, override: painOverride ?? null, isPC });
            if (painOverride) {
                emitRaw(painOverride, `pain-override-${actor.name}`, "PAIN");
            } else if (isPC) {
                const pcPain = this.handler.getPCSound(actor, "PAIN");
                Logger.log(`DnD5e | PC Pain sound: ${pcPain} (delay: ${delay}ms)`);
                emit(pcPain, `pc-pain-${actor.name}`, "PAIN");
            } else {
                const painSound = this.handler?.resolver?.resolveNpcVocal?.(actor, "PAIN", {
                    detectMonsterPain: (a) => this.detectMonsterPain(a)
                }) ?? this.detectMonsterPain(actor);
                Logger.log(`DnD5e | Monster pain sound: ${painSound}`);
                if (trace) this._traceNative("vocal.monsterPainKey", { actor: actor.name, painSound });
                if (painSound) emit(painSound, `monster-pain-${actor.name}`, "PAIN");
                else if (trace) this._traceNative("vocal.monsterPainKey", "detectMonsterPain returned empty key");
            }
        }
    }

    detectMonsterPain(actor) {
        if (!game.ionrift?.library?.classifyCreature) {
            Logger.warn("DnD5e | Library not loaded, using generic monster sound");
            return pickBoundMonsterPainKey(null, this.handler?.resolver, SOUND_EVENTS);
        }

        const classification = game.ionrift.library.classifyCreature(actor);
        Logger.log(`DnD5e | Classification for ${actor.name}:`, classification);
        Logger.log(`DnD5e | -> type: "${classification?.type}", subtype: "${classification?.subtype}", sound: "${classification?.sound}"`);

        const subtypeKey = classification?.type && classification?.subtype
            ? getSubtypeVocalKey(classification.type, classification.subtype)
            : null;
        if (subtypeKey) {
            Logger.log(`DnD5e | -> subtypeKey (with prefix fallback): "${subtypeKey}"`);
        }

        const painKey = pickBoundMonsterPainKey(classification, this.handler?.resolver, SOUND_EVENTS);
        Logger.log(`DnD5e | Monster pain resolved to bound key: ${painKey}`);
        return painKey;
    }

    _getSubtypeVocalKey(type, subtype) {
        return getSubtypeVocalKey(type, subtype);
    }

    /**
     * Native dnd5e attack result handler (no Midi-QOL).
     * Called from dnd5e.rollAttackV2 with the full D20Roll array and subject data.
     *
     * Phase 1 (swing sound) already fired via postUseActivity -> handleWeaponSound.
     * This handler is Phase 2: play the hit/miss/crit RESULT stinger based on the roll.
     *
     * Hit/miss detection logic (mirrors dnd5e's own chat card rendering):
     *   isMiss = !isCritical && (total < target || isFumble)
     *   isCritical = nat 20 (or criticalThreshold)
     *   isFumble   = nat 1
     *
     * Limitations:
     * - options.target (the single targeted AC) is only populated when exactly 1 target
     *   is selected. With 0 or 2+ targets it is undefined -- we skip result sounds in that
     *   case since we cannot determine hit/miss without Midi-QOL.
     * - Normal hits defer impact and pain sounds to handleNativeDamage (dnd5e.rollDamageV2).
     *
     * @param {Item5e}         item      The item that was used.
     * @param {D20Roll[]}      rolls     The rolls array from dnd5e.rollAttackV2.
     * @param {Activity|null}  activity  The attack activity, when available.
     */
    handleNativeAttack(item, rolls, activity = null) {
        if (!item) {
            this._traceNative("attack.skip", "no item on rollAttackV2 payload");
            return;
        }

        // rolls is the D20Roll[] array from rollAttackV2 -- not a single Roll object.
        // Guard: if caller passes a single Roll (legacy code path), wrap it.
        const rollArray = Array.isArray(rolls) ? rolls : (rolls ? [rolls] : []);
        const roll = rollArray[0];

        if (!roll) {
            this._traceNative("attack.skip", "no roll object in rollAttackV2 payload");
            Logger.log("DnD5e Native | No roll object received, skipping result stinger");
            return;
        }

        const isFumble   = roll.isFumble   ?? false;
        const isCritical = roll.isCritical ?? false;
        const total      = roll.total      ?? 0;
        const rollTargetAc = roll.options?.target ?? null;
        const target     = this._resolveNativeAttackAc(roll);

        this._traceNative("attack.evaluate", {
            item: this._summarizeItem(item),
            activity: this._summarizeActivity(activity),
            roll: this._summarizeRoll(roll),
            rollTargetAc,
            resolvedTargetAc: target,
            isFumble,
            isCritical,
            total
        });

        Logger.log(`DnD5e Native | Attack result - total:${total}, target(AC):${target ?? "?"}, crit:${isCritical}, fumble:${isFumble}`);

        const orch = this.handler?.orchestrator;
        const settleGraceMs = orch?.getNamedOffset?.("DICE_SETTLE_GRACE") ?? 100;
        const nativeTargets = Array.from(globalThis.game?.user?.targets ?? []);
        const missSubject = nativeTargets[0] ?? this._getNativeTargets(item, activity, false)[0] ?? null;
        const missOverride = this._getItemMissOverride(item);
        const missKey = this._getMissKey(item);
        const emitNativeMiss = (delay, reason) => {
            const origin = originFromToken(missSubject) || originFromActor(missSubject);
            if (missOverride === null) {
                this._traceNative("attack.missMuted", { item: item.name, reason });
                Logger.log(`DnD5e Native | Miss muted for ${item.name} (${reason})`);
            } else if (missOverride) {
                Logger.log(`DnD5e Native | Miss item override: ${missOverride}`);
                this._playTraced(missOverride, { delay, origin, spatialKey: missKey }, `${reason}-override`);
            } else {
                this._playTraced(missKey, { delay, origin }, reason);
            }
        };

        if (isFumble) {
            this._traceNative("attack.outcome", "fumble -> ROLL_FUMBLE + miss");
            Logger.log("DnD5e Native | Fumble! Playing fumble + miss stingers");
            const rawImpact = consumeMaxImpact(nativeTargets);
            const fumbleDelayBase = orch?.getNamedOffset("FUMBLE_MISS_DELAY") ?? 200;
            waitFor3dDiceSettle(({ waitedMs, had3dDice, settleGraceMs: grace }) => {
                const { impactDelayMs } = composeImpactDelay({
                    impactDelayMs: rawImpact.impactDelayMs,
                    waitedMs,
                    had3dDice,
                    settleGraceMs: grace
                });
                const fumbleStart = had3dDice ? grace : 0;
                this._playTraced(SOUND_EVENTS.ROLL_FUMBLE, fumbleStart, "attack-fumble");
                const fumbleDelay = Math.max(fumbleStart + fumbleDelayBase, impactDelayMs);
                emitNativeMiss(fumbleDelay, "attack-fumble-miss");
            }, { settleGraceMs });
            return;
        }

        if (isCritical) {
            this._traceNative("attack.outcome", "critical -> ROLL_CRIT + decoration");
            Logger.log("DnD5e Native | Critical hit! Playing crit stinger");
            const rawImpact = peekMaxImpact(nativeTargets);
            const critDelay = orch?.getNamedOffset("CRIT_DECORATION_DELAY") ?? 300;
            waitFor3dDiceSettle(({ waitedMs, had3dDice, settleGraceMs: grace }) => {
                const { impactDelayMs } = composeImpactDelay({
                    impactDelayMs: rawImpact.impactDelayMs,
                    waitedMs,
                    had3dDice,
                    settleGraceMs: grace
                });
                this._playTraced(SOUND_EVENTS.ROLL_CRIT, impactDelayMs, "attack-crit");
                this._playTraced(SOUND_EVENTS.CRIT_DECORATION, impactDelayMs + critDelay, "attack-crit-decoration");
            }, { settleGraceMs });
            return;
        }

        if (target === undefined || target === null) {
            this._traceNative("attack.outcome", "skip stinger -> could not resolve target AC (need exactly 1 target with known AC)");
            Logger.log("DnD5e Native | No single target selected - skipping result stinger (no Midi-QOL)");
            return;
        }

        const isMiss = total < target;
        if (isMiss) {
            const rawImpact = consumeMaxImpact(nativeTargets);
            waitFor3dDiceSettle(({ waitedMs, had3dDice, settleGraceMs: grace }) => {
                const { impactDelayMs } = composeImpactDelay({
                    impactDelayMs: rawImpact.impactDelayMs,
                    waitedMs,
                    had3dDice,
                    settleGraceMs: grace
                });
                this._traceNative("attack.outcome", { result: "miss", missKey, missOverride: missOverride ?? null, total, targetAc: target, impactDelayMs });
                Logger.log(`DnD5e Native | Miss (${total} < AC ${target}) - playing ${missOverride || missKey}`);
                emitNativeMiss(impactDelayMs, "attack-miss");
            }, { settleGraceMs });
        } else {
            this._traceNative("attack.outcome", { result: "hit", total, targetAc: target, note: "impact deferred to rollDamageV2" });
            Logger.log(`DnD5e Native | Hit (${total} >= AC ${target}) - deferring impact to damage roll`);
        }
    }

    /**
     * Native dnd5e damage handler (no Midi-QOL).
     * Called from dnd5e.rollDamageV2 after the damage roll resolves.
     *
     * Phase 1 (swing) fires via postUseActivity. Phase 2 (miss/crit/fumble) fires via
     * rollAttackV2. This handler is Phase 3: strike landed + target pain/death vocals.
     *
     * Targets come from game.user.targets at roll time. If none are selected, a generic
     * impact still plays so damage rolls are not silent.
     *
     * @param {DamageRoll[]} rolls
     * @param {Activity|null} activity
     */
    handleNativeDamage(rolls, activity) {
        const rollArray = Array.isArray(rolls) ? rolls : (rolls ? [rolls] : []);
        if (!rollArray.length) {
            this._traceNative("damage.skip", "no rolls in rollDamageV2 payload");
            Logger.log("DnD5e Native | No damage rolls received, skipping");
            return;
        }

        const item = activity?.item ?? null;
        const totalDamage = rollArray.reduce((sum, roll) => sum + Math.max(0, roll.total ?? 0), 0);

        const now = Date.now();
        const sig = `${item?.id ?? "unknown"}:${totalDamage}:${rollArray.map(r => r.formula).join("|")}`;
        const isSameRollRef = Boolean(rollArray[0] && this._lastNativeDamageRollRef === rollArray[0]);
        const isSameTickSig = Boolean(
            sig
            && this._lastNativeDamageSig === sig
            && typeof this._lastNativeDamageAt === "number"
            && (now - this._lastNativeDamageAt) < 200
        );
        if (isSameRollRef || isSameTickSig) {
            this._traceNative("damage.skip", { reason: "duplicate signature", sig });
            Logger.log(`DnD5e Native | Duplicate damage roll ${sig}, skipping`);
            return;
        }
        this._lastNativeDamageRollRef = rollArray[0];
        this._lastNativeDamageSig = sig;
        this._lastNativeDamageAt = now;

        this._traceNative("damage.start", {
            item: this._summarizeItem(item),
            activity: this._summarizeActivity(activity),
            totalDamage,
            rollTypes: rollArray.map(r => r.options?.type ?? null)
        });

        Logger.log(`DnD5e Native | Damage roll - total:${totalDamage}, item:${item?.name ?? "unknown"}`);

        if (item?.type === "consumable") {
            this._traceNative("damage.skip", { reason: "consumable", item: item.name });
            Logger.log(`DnD5e Native | Skipping damage sounds for consumable: ${item.name}`);
            return;
        }

        const healingTypes = CONFIG.DND5E?.healingTypes ?? {};
        const isHealing = rollArray.every((roll) => {
            const type = roll.options?.type;
            return type === "healing" || type === "temphp" || type in healingTypes;
        });
        if (isHealing) {
            this._traceNative("damage.skip", { reason: "healing roll types", types: rollArray.map(r => r.options?.type ?? null) });
            Logger.log("DnD5e Native | Skipping damage sounds - healing effect");
            return;
        }

        const MAX_TARGETS = 20;
        const targets = this._getNativeTargets(item, activity, true);
        const scopeSize = targets.length;
        const allTargets = targets.slice(0, MAX_TARGETS);

        this._processDamageTargets(allTargets, totalDamage, item, scopeSize, "DnD5e Native", true);
        this._cachedNativeAttackContext = null;
    }
}

Object.assign(DnD5eAdapter.prototype, dnd5eNativeTargetResolverMethods);
