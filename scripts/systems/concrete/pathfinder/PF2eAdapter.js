import { SystemAdapter } from "../../SystemAdapter.js";
import { SOUND_EVENTS } from "../../../data/constants.js";
import { Logger } from "../../../utils/Logger.js";
import { getSubtypeVocalKey, pickBoundMonsterPainKey } from "../../../data/maps/MonsterVocalMap.js";
import { VocalLayerService } from "../../../services/playback/VocalLayerService.js";
import { originFromActor, originFromToken } from "../../../services/playback/SoundOrigin.js";
import { peekMaxImpact, consumeNextImpact, consumeMaxImpact } from "../../../services/playback/ImpactDeferralService.js";
import { ensureDiceSoNiceObserver, waitFor3dDiceSettle, composeImpactDelay } from "../../../services/playback/DiceSoNiceService.js";

export class PF2eAdapter extends SystemAdapter {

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

        const checks = [
            { path: "system.attributes.hp.value", desc: "HP (Current)" },
            { path: "system.attributes.hp.max", desc: "HP (Max)" },
        ];

        for (const check of checks) {
            const val = foundry.utils.getProperty(actor, check.path);
            if (val === undefined) {
                issues.push(`${check.desc} missing at '${check.path}'`);
            }
        }

        return issues;
    }

    registerHooks() {
        Logger.log("PF2e Adapter Active");
        ensureDiceSoNiceObserver();

        Hooks.on("createChatMessage", (message, options, userId) => {
            if (!game.user.isGM) return;

            const pf2e = message.flags?.pf2e;
            if (!pf2e) return;

            const context = pf2e.context;
            const ctxType = context?.type ?? null;

            if (ctxType === "attack-roll" || ctxType === "strike-attack-roll" || ctxType === "spell-attack-roll") {
                this._handleAttackRoll(message, context);
            } else if (ctxType === "damage-roll") {
                this._handleDamageRoll(message, context);
            } else if (ctxType === "spell-cast" || (!ctxType && (pf2e.casting || pf2e.origin?.type === "spell"))) {
                this._handleSpellCast(message, context);
            }
        });

        // Hero Point gain/spend sounds.
        // Seed initial values and snapshot on preUpdateActor (when GM-initiated) so
        // updateActor on the GM client detects both GM- and player-initiated changes.
        this._heroPoints = new Map();
        const seedHeroPoints = () => {
            if (!game.actors) return;
            for (const actor of game.actors) {
                if (actor.type === "character") {
                    this._heroPoints.set(actor.id, actor.system?.resources?.heroPoints?.value ?? 0);
                }
            }
        };
        if (game.ready) seedHeroPoints();
        else Hooks.once("ready", seedHeroPoints);

        Hooks.on("createActor", (actor) => {
            if (!game.user.isGM || actor.type !== "character") return;
            this._heroPoints.set(actor.id, actor.system?.resources?.heroPoints?.value ?? 0);
        });

        Hooks.on("deleteActor", (actor) => {
            this._heroPoints?.delete(actor.id);
        });

        Hooks.on("preUpdateActor", (actor, changes) => {
            if (!game.user.isGM || actor.type !== "character") return;
            if (foundry.utils.getProperty(changes, "system.resources.heroPoints.value") === undefined) return;
            this._heroPoints.set(actor.id, actor.system?.resources?.heroPoints?.value ?? 0);
        });

        Hooks.on("updateActor", (actor, changes) => {
            if (!game.user.isGM || actor.type !== "character") return;
            const newVal = foundry.utils.getProperty(changes, "system.resources.heroPoints.value");
            if (newVal === undefined) return;
            const oldVal = this._heroPoints.get(actor.id);
            this._heroPoints.set(actor.id, newVal);
            if (oldVal === undefined || newVal === oldVal) return;
            Logger.log(`PF2e | Hero Points: ${oldVal} -> ${newVal}`);
            if (newVal > oldVal) {
                const gainSound = actor.getFlag("ionrift-resonance", "sound_hero_point_gain");
                if (gainSound) this.handler.play(gainSound);
                else this.play("HERO_POINT_GAIN");
            } else {
                const spendSound = actor.getFlag("ionrift-resonance", "sound_hero_point_use");
                if (spendSound) this.handler.play(spendSound);
                else this.play("HERO_POINT_USE");
            }
        });
    }


    // Phase 1 + 2: Attack roll (ASK swing + ANSWER outcome) ───────────

    _playSpellCastSound(item, actor, cooldownMs = 2500) {
        if (!item || item.type !== "spell") return false;
        this._recentSpellCastAt ??= new Map();
        const dedupKey = `${actor?.id ?? "no-actor"}:${item.id ?? item.slug ?? item.name}`;
        const now = Date.now();
        const lastAt = this._recentSpellCastAt.get(dedupKey) ?? 0;
        if (now - lastAt < cooldownMs) {
            Logger.log(`PF2e | Skipping duplicate spell cast sound for ${item.name} (${now - lastAt}ms < ${cooldownMs}ms)`);
            return false;
        }
        if (this._recentSpellCastAt.size > 100) this._recentSpellCastAt.clear();
        this._recentSpellCastAt.set(dedupKey, now);

        const soundKey = this.handler.pickSound(item, actor?.name, actor);
        const resolver = this.handler?.resolver;
        const overrideSpellEffect = resolver?._lastSpellAttackOverride ?? false;

        const vocalDelay = VocalLayerService.shouldTrigger(item)
            ? VocalLayerService.playAndGetDelay(this.handler, item)
            : 0;

        const traitKey = this._getSpellTraitKey(item);
        const effectKey = traitKey ?? SOUND_EVENTS.ASK_GENERIC_MAGIC;

        const caster = originFromActor(actor);
        const burst = originFromToken(game.user?.targets?.first?.()) || caster;
        if (overrideSpellEffect) {
            Logger.log(`PF2e | NPC spell override, ${soundKey} only (no effect sound)`);
            this.handler.playItemSound(soundKey, item, vocalDelay, 1000, caster);
        } else if (soundKey && soundKey !== effectKey && resolver?.resolveKey(soundKey)) {
            const orch = this.handler?.orchestrator;
            const effectDelay = (orch?.getNamedOffset?.("MONSTER_SPELL_EFFECT_DELAY") ?? 250) + vocalDelay;
            Logger.log(`PF2e | NPC spell vocal ${soundKey} + effect ${effectKey} (+${effectDelay}ms)`);
            this.handler.playItemSound(soundKey, item, vocalDelay, 1000, caster);
            this.handler.playItemSound(effectKey, item, effectDelay, 1000, burst);
        } else if (traitKey) {
            Logger.log(`PF2e | Spell trait key: ${traitKey} (vocalDelay: ${vocalDelay}ms)`);
            this.handler.playItemSoundWithFallback(soundKey, traitKey, item, vocalDelay, burst);
        } else {
            this.handler.playItemSound(soundKey, item, vocalDelay, 1000, burst);
        }
        return true;
    }

    _handleSpellCast(message, _context) {
        const item = this._getItemFromMessage(message);
        if (!item || item.type !== "spell") return;
        const actor = message.actor ?? (item?.actor || null);
        this._playSpellCastSound(item, actor, 2500);
    }

    _handleAttackRoll(message, context) {
        const item = this._getItemFromMessage(message);
        const actor = message.actor ?? (item?.actor || null);

        // Phase 1 (ASK): weapon swing / spell cast
        if (item) {
            if (item.type === "spell") {
                this._playSpellCastSound(item, actor, 2500);
            } else {
                const soundKey = this.handler.pickSound(item, actor?.name, actor);
                this.handler.playItemSound(soundKey, item, 0, 500);
            }
        } else {
            this.play(SOUND_EVENTS.ASK_GENERIC_MELEE);
        }

        // Phase 2 (ANSWER): outcome stinger
        const outcome = this._normaliseOutcome(context.outcome);
        this._handleOutcome(outcome, item, message);
    }

    /**
     * PF2e stores outcome as a string ("criticalFailure", "failure", "success",
     * "criticalSuccess") or occasionally as a numeric DoS (0-3).
     * Normalise to a consistent string.
     */
    _normaliseOutcome(raw) {
        if (typeof raw === "number") {
            return ["criticalFailure", "failure", "success", "criticalSuccess"][raw] ?? null;
        }
        return raw ?? null;
    }

    _handleOutcome(outcome, item, message = null) {
        const orch = this.handler?.orchestrator;
        const targets = message ? this._getTargets(message) : [];
        const targetToken = targets[0] ?? null;
        const settleGraceMs = orch?.getNamedOffset?.("DICE_SETTLE_GRACE") ?? 100;

        if (outcome === "criticalFailure") {
            const rawImpact = consumeNextImpact(targetToken);
            const missKey = this._getMissKey(item);
            const fumbleDelayBase = orch?.getNamedOffset("FUMBLE_MISS_DELAY") ?? 200;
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
                this.playAt(missKey, targetToken, fumbleDelay);
            }, { settleGraceMs });

        } else if (outcome === "failure") {
            const rawImpact = consumeNextImpact(targetToken);
            const missKey = this._getMissKey(item);
            waitFor3dDiceSettle(({ waitedMs, had3dDice, settleGraceMs: grace }) => {
                const { impactDelayMs } = composeImpactDelay({
                    impactDelayMs: rawImpact.impactDelayMs,
                    waitedMs,
                    had3dDice,
                    settleGraceMs: grace
                });
                Logger.log(`PF2e | Miss type: ${missKey}`);
                this.playAt(missKey, targetToken, impactDelayMs);
            }, { settleGraceMs });

        } else if (outcome === "criticalSuccess") {
            const rawImpact = peekMaxImpact(targets);
            const critDelay = orch?.getNamedOffset("CRIT_DECORATION_DELAY") ?? 300;
            waitFor3dDiceSettle(({ waitedMs, had3dDice, settleGraceMs: grace }) => {
                const { impactDelayMs } = composeImpactDelay({
                    impactDelayMs: rawImpact.impactDelayMs,
                    waitedMs,
                    had3dDice,
                    settleGraceMs: grace
                });
                this.play(SOUND_EVENTS.ROLL_CRIT, impactDelayMs);
                this.play(SOUND_EVENTS.CRIT_DECORATION, impactDelayMs + critDelay);
            }, { settleGraceMs });
        }
        // "success" (normal hit): damage roll hook handles CORE_HIT + vocals
    }

    _getMissKey(item) {
        if (!item) return SOUND_EVENTS.MISS;

        if (item.type === "spell") return SOUND_EVENTS.CORE_MISS_MAGIC;

        if (item.type === "weapon" || item.type === "melee") {
            const group = item.system?.group;
            const traits = item.system?.traits?.value ?? [];
            const isRanged = item.isRanged || group === "bow" || group === "dart" || group === "sling"
                || traits.some(t => t === "thrown" || t.startsWith("thrown-") || t === "propulsive");
            if (isRanged) return SOUND_EVENTS.CORE_MISS_RANGED;
        }

        return SOUND_EVENTS.MISS;
    }

    // Phase 3: Damage roll (hit impact + vocals) ──────────────────────

    _handleDamageRoll(message, context) {
        const item = this._getItemFromMessage(message);
        const actor = message.actor ?? (item?.actor || null);

        // Skip hit/blood damage sounds for healing, but ensure spell cast SFX plays if not already triggered
        if (this._isHealing(message, item)) {
            if (item?.type === "spell") {
                this._playSpellCastSound(item, actor, 8000);
            }
            Logger.log("PF2e | Skipping damage sounds for healing effect");
            return;
        }

        if (item?.type === "spell") {
            this._playSpellCastSound(item, actor, 8000);
        }

        // Deduplicate: track last processed message
        if (message.id && this._lastDamageMessageId === message.id) {
            Logger.log(`PF2e | Duplicate damage message ${message.id}, skipping`);
            return;
        }
        if (message.id) this._lastDamageMessageId = message.id;

        // Collect targets from flags or game targeting
        const targets = this._getTargets(message);
        const totalDamage = message.rolls?.[0]?.total ?? 0;

        const MAX_TARGETS = 20;
        const AOE_THRESHOLD = 3;
        const MAX_AOE_VOCALS = 5;

        const orch = this.handler?.orchestrator;
        const VOCAL_STAGGER = orch?.getNamedOffset("VOCAL_STAGGER") ?? 400;
        const AOE_VOCAL_MAX = orch?.getNamedOffset("AOE_VOCAL_MAX") ?? 400;
        const SPELL_BONUS = (item?.type === "spell") ? (orch?.getNamedOffset("SPELL_AUDIO_BONUS") ?? 150) : 0;
        const settleGraceMs = orch?.getNamedOffset?.("DICE_SETTLE_GRACE") ?? 100;

        const allTargets = targets.slice(0, MAX_TARGETS);
        const isAoE = allTargets.length > AOE_THRESHOLD;

        Logger.log(`PF2e | Damage: ${totalDamage} to ${allTargets.length} targets, AoE=${isAoE}`);

        if (isAoE) {
            const rawImpact = consumeMaxImpact(allTargets);
            const vocalCandidates = [];
            for (const token of allTargets) {
                const actor = token.actor;
                if (!actor) continue;
                const { isDead, isPC } = this._assessTarget(actor, totalDamage);
                vocalCandidates.push({ actor, isPC, isDead });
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
                this.playAt(SOUND_EVENTS.BLOODY_HIT, firstTarget, impactDelayMs);

                const vocalFloor = finishDelayMs > 0 ? Math.max(impactDelayMs, finishDelayMs + 80) : impactDelayMs;
                const shuffled = vocalCandidates.sort(() => Math.random() - 0.5);
                shuffled.slice(0, MAX_AOE_VOCALS).forEach((target) => {
                    const stagger = vocalFloor + Math.floor(Math.random() * AOE_VOCAL_MAX) + SPELL_BONUS;
                    this._playVocalForTarget(target.actor, target.isPC, target.isDead, stagger);
                });
            }, { settleGraceMs });

        } else if (allTargets.length > 0) {
            const preparedTargets = [];
            for (const token of allTargets) {
                const actor = token.actor;
                if (!actor) {
                    Logger.log("PF2e | No actor for token, skipping");
                    continue;
                }
                const assessment = this._assessTarget(actor, totalDamage);
                const { isDead, isPC, currentHp, maxHp, estimatedHp } = assessment;
                Logger.log(`PF2e | ${actor.name} HP: ${currentHp}/${maxHp} -> est. ${estimatedHp} after ${totalDamage} dmg (PC: ${isPC})`);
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
                    this.playAt(SOUND_EVENTS.BLOODY_HIT, entry.token, impactDelayMs);
                    const baseVocalDelay = impactDelayMs + VOCAL_STAGGER + SPELL_BONUS;
                    const vocalDelay = finishDelayMs > 0 ? Math.max(baseVocalDelay, finishDelayMs + 120) : baseVocalDelay;
                    this._playVocalForTarget(entry.actor, entry.isPC, entry.isDead, vocalDelay);
                }
            }, { settleGraceMs });
        } else {
            // No targets resolved (player didn't target before rolling).
            // Still play a generic hit impact so damage isn't silent.
            waitFor3dDiceSettle(({ had3dDice, settleGraceMs: grace }) => {
                Logger.log("PF2e | No targets resolved, playing generic hit impact");
                this.play(SOUND_EVENTS.BLOODY_HIT, had3dDice ? grace : 0);
            }, { settleGraceMs });
        }
    }

    _assessTarget(actor, totalDamage) {
        const hp = actor.system?.attributes?.hp;
        const isPC = actor.type === "character";
        const currentHp = hp?.value ?? 0;
        const maxHp = hp?.max ?? 1;
        const estimatedHp = currentHp - totalDamage;

        let isDead;
        if (isPC) {
            // PF2e: dying at 0 HP, instant death if overflow >= max
            const overflow = Math.abs(Math.min(0, estimatedHp));
            isDead = overflow >= maxHp;
        } else {
            isDead = estimatedHp <= 0;
        }

        return { isDead, isPC, currentHp, maxHp, estimatedHp };
    }

    _isHealing(message, item) {
        const traits = item?.system?.traits?.value ?? [];
        if (traits.includes("healing") || traits.includes("vitality")) return true;

        const damageInstances = message.flags?.pf2e?.damageRoll?.instances;
        if (Array.isArray(damageInstances)) {
            return damageInstances.every(i =>
                i.type === "healing" || i.type === "temphp" ||
                i.type === "vitality" || i.type === "positive"
            );
        }
        return false;
    }

    // Vocal layer (ported from DnD5eAdapter) ──────────────────────────

    _playVocalForTarget(actor, isPC, isDead, delay) {
        if (isDead) {
            Logger.log(`PF2e | ${actor.name} killed! Playing death sound`);
            const deathOverride = actor.getFlag("ionrift-resonance", "sound_death");
            if (deathOverride) {
                this.playAt(deathOverride, actor, delay, isPC ? this.handler.getPCSound(actor, "DEATH") : SOUND_EVENTS.CORE_MONSTER_DEATH);
            } else if (isPC) {
                this.playAt(this.handler.getPCSound(actor, "DEATH"), actor, delay);
            } else {
                const deathSound = this.handler?.resolver?.resolveNpcVocal?.(actor, "DEATH")
                    ?? SOUND_EVENTS.CORE_MONSTER_DEATH;
                this.playAt(deathSound, actor, delay);
            }
        } else {
            Logger.log(`PF2e | ${actor.name} took damage, playing pain`);
            const painOverride = actor.getFlag("ionrift-resonance", "sound_pain");
            if (painOverride) {
                this.playAt(painOverride, actor, delay, isPC ? this.handler.getPCSound(actor, "PAIN") : SOUND_EVENTS.CORE_MONSTER_PAIN);
            } else if (isPC) {
                const pcPain = this.handler.getPCSound(actor, "PAIN");
                Logger.log(`PF2e | PC Pain sound: ${pcPain} (delay: ${delay}ms)`);
                this.playAt(pcPain, actor, delay);
            } else {
                const painSound = this.handler?.resolver?.resolveNpcVocal?.(actor, "PAIN", {
                    detectMonsterPain: (a) => this._detectMonsterPain(a)
                }) ?? this._detectMonsterPain(actor);
                Logger.log(`PF2e | Monster pain sound: ${painSound}`);
                if (painSound) this.playAt(painSound, actor, delay);
            }
        }
    }

    _detectMonsterPain(actor) {
        if (!game.ionrift?.library?.classifyCreature) {
            Logger.warn("PF2e | Library not loaded, using generic monster sound");
            return pickBoundMonsterPainKey(null, this.handler?.resolver, SOUND_EVENTS);
        }

        const classification = game.ionrift.library.classifyCreature(actor);
        Logger.log(`PF2e | Classification for ${actor.name}:`, classification);

        const painKey = pickBoundMonsterPainKey(classification, this.handler?.resolver, SOUND_EVENTS);
        Logger.log(`PF2e | Monster pain resolved to bound key: ${painKey}`);
        return painKey;
    }

    _getSubtypeVocalKey(type, subtype) {
        return getSubtypeVocalKey(type, subtype);
    }

    // PF2e-specific spell trait mapping ────────────────────────────────

    _getSpellTraitKey(item) {
        const traits = item?.system?.traits?.value ?? [];

        if (traits.includes("fire")) return SOUND_EVENTS.SPELL_FIRE;
        if (traits.includes("cold")) return SOUND_EVENTS.SPELL_ICE;
        if (traits.includes("electricity")) return SOUND_EVENTS.SPELL_LIGHTNING;
        if (traits.includes("acid")) return SOUND_EVENTS.SPELL_ACID;
        if (traits.includes("mental") || traits.includes("sonic")) return SOUND_EVENTS.SPELL_PSYCHIC;
        if (traits.includes("void") || traits.includes("negative")) return SOUND_EVENTS.SPELL_VOID;
        if (traits.includes("healing") || traits.includes("vitality") || traits.includes("positive")) return SOUND_EVENTS.SPELL_HEAL;

        return null;
    }

    // Utilities ────────────────────────────────────────────────────────

    _getItemFromMessage(message) {
        if (message.item) return message.item;

        try {
            const origin = message.flags?.pf2e?.origin;
            if (origin?.uuid) {
                const item = fromUuidSync(origin.uuid);
                if (item) return item;
            }
        } catch (e) {
            Logger.log(`PF2e | fromUuidSync failed: ${e.message}`);
        }

        return null;
    }

    _getTargets(message) {
        // PF2e stores target in flags.pf2e.context.target or legacy flags.pf2e.target
        const targetFlags = message.flags?.pf2e?.context?.target ?? message.flags?.pf2e?.target;
        if (targetFlags?.token) {
            try {
                const token = typeof targetFlags.token === "string" ? fromUuidSync(targetFlags.token) : targetFlags.token;
                if (token) return [token.object ?? token];
            } catch {}
        }
        if (targetFlags?.actor) {
            try {
                const actorDoc = typeof targetFlags.actor === "string" ? fromUuidSync(targetFlags.actor) : targetFlags.actor;
                const activeToken = actorDoc?.getActiveTokens?.()[0];
                if (activeToken) return [activeToken.document ?? activeToken];
            } catch {}
        }

        // Fallback: current user targets (unreliable after-the-fact, but better than nothing)
        const userTargets = game.user.targets;
        if (userTargets?.size > 0) return [...userTargets];

        return [];
    }
}
