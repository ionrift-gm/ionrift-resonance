import { QuizNightIntegration } from "./QuizNightIntegration.js";
import { RespiteIntegration } from "./RespiteIntegration.js";
import { WaterlineIntegration } from "./WaterlineIntegration.js";
import { CursewrightIntegration } from "./CursewrightIntegration.js";
import { VoiceIntegration } from "./VoiceIntegration.js";
import { TripwireIntegration } from "./TripwireIntegration.js";
import { LuminanceIntegration } from "./LuminanceIntegration.js";
import { QolIntegration } from "./QolIntegration.js";
import { PuzzlesIntegration } from "./PuzzlesIntegration.js";
import { DirectorIntegration } from "./DirectorIntegration.js";
import { CurioIntegration } from "./CurioIntegration.js";
import { TokenLifeIntegration } from "./TokenLifeIntegration.js";

/**
 * Visibility policies for Resonance module integrations:
 *   - PUBLIC:     Always listed in Resonance Calibration (dimmed "Inactive" when not installed or disabled).
 *                 Reserved for publicly listed Foundry VTT packages.
 *   - INSTALLED:  Hidden unless the target module package is installed in `game.modules` (dimmed "Inactive"
 *                 when installed on disk but disabled in the current world).
 *                 Used for Patreon and Early Access modules.
 *   - INCUBATING: Hidden unless the target module is active in the current world or `ionrift-devtools`
 *                 is active. Used for unreleased modules in studio development.
 */
export const INTEGRATION_VISIBILITY = Object.freeze({
    PUBLIC: "public",
    INSTALLED: "installed",
    INCUBATING: "incubating"
});

/**
 * Single source of truth for cross-module integrations surfaced in Resonance Calibration
 * and wired by SoundHandler.
 */
export const INTEGRATION_REGISTRY = Object.freeze([
    {
        id: "quizNight",
        tabId: "quiz-night",
        handlerProp: "quizNightIntegration",
        icon: "fas fa-question-circle",
        visibility: INTEGRATION_VISIBILITY.PUBLIC,
        flagKey: "QUIZ_NIGHT_INTEGRATION",
        IntegrationClass: QuizNightIntegration,
        i18n: Object.freeze({
            tab: "ionrift-resonance.config.integration.tabQuizNight",
            header: "ionrift-resonance.config.integration.headerQuizNight",
            desc: "ionrift-resonance.config.integration.quizNightDesc",
            notActiveTitle: "ionrift-resonance.config.integration.quizNightNotActiveTitle",
            notActiveHeading: "ionrift-resonance.config.integration.quizNightNotActiveHeading",
            notActiveDesc: "ionrift-resonance.config.integration.quizNightNotActiveDesc",
            updateTitle: "ionrift-resonance.config.integration.quizNightUpdateTitle",
            updateDesc: "ionrift-resonance.config.integration.quizNightUpdateDesc"
        })
    },
    {
        id: "respite",
        tabId: "respite",
        handlerProp: "respiteIntegration",
        icon: "fas fa-campground",
        visibility: INTEGRATION_VISIBILITY.PUBLIC,
        flagKey: "RESPITE_INTEGRATION",
        IntegrationClass: RespiteIntegration,
        i18n: Object.freeze({
            tab: "ionrift-resonance.config.integration.tabRespite",
            header: "ionrift-resonance.config.integration.headerRespite",
            desc: "ionrift-resonance.config.integration.respiteDesc",
            notActiveTitle: "ionrift-resonance.config.integration.respiteNotActiveTitle",
            notActiveHeading: "ionrift-resonance.config.integration.respiteNotActiveHeading",
            notActiveDesc: "ionrift-resonance.config.integration.respiteNotActiveDesc",
            updateTitle: "ionrift-resonance.config.integration.respiteUpdateTitle",
            updateDesc: "ionrift-resonance.config.integration.respiteUpdateDesc"
        })
    },
    {
        id: "waterline",
        tabId: "waterline",
        handlerProp: "waterlineIntegration",
        icon: "fas fa-water",
        visibility: INTEGRATION_VISIBILITY.PUBLIC,
        flagKey: "WATERLINE_INTEGRATION",
        IntegrationClass: WaterlineIntegration,
        i18n: Object.freeze({
            tab: "ionrift-resonance.config.integration.tabWaterline",
            header: "ionrift-resonance.config.integration.headerWaterline",
            desc: "ionrift-resonance.config.integration.waterlineDesc",
            notActiveTitle: "ionrift-resonance.config.integration.waterlineNotActiveTitle",
            notActiveHeading: "ionrift-resonance.config.integration.waterlineNotActiveHeading",
            notActiveDesc: "ionrift-resonance.config.integration.waterlineNotActiveDesc",
            updateTitle: "ionrift-resonance.config.integration.waterlineUpdateTitle",
            updateDesc: "ionrift-resonance.config.integration.waterlineUpdateDesc"
        })
    },
    {
        id: "cursewright",
        tabId: "cursewright",
        handlerProp: "cursewrightIntegration",
        icon: "fas fa-ring",
        visibility: INTEGRATION_VISIBILITY.INSTALLED,
        flagKey: "CURSEWRIGHT_INTEGRATION",
        IntegrationClass: CursewrightIntegration,
        i18n: Object.freeze({
            tab: "ionrift-resonance.config.integration.tabCursewright",
            header: "ionrift-resonance.config.integration.headerCursewright",
            desc: "ionrift-resonance.config.integration.cursewrightDesc",
            notActiveTitle: "ionrift-resonance.config.integration.cursewrightNotActiveTitle",
            notActiveHeading: "ionrift-resonance.config.integration.cursewrightNotActiveHeading",
            notActiveDesc: "ionrift-resonance.config.integration.cursewrightNotActiveDesc",
            updateTitle: "ionrift-resonance.config.integration.cursewrightUpdateTitle",
            updateDesc: "ionrift-resonance.config.integration.cursewrightUpdateDesc"
        })
    },
    {
        id: "voice",
        tabId: "voice",
        handlerProp: "voiceIntegration",
        icon: "fas fa-comment-dots",
        visibility: INTEGRATION_VISIBILITY.INSTALLED,
        flagKey: "VOICE_INTEGRATION",
        IntegrationClass: VoiceIntegration,
        i18n: Object.freeze({
            tab: "ionrift-resonance.config.integration.tabVoice",
            header: "ionrift-resonance.config.integration.headerVoice",
            desc: "ionrift-resonance.config.integration.voiceDesc",
            notActiveTitle: "ionrift-resonance.config.integration.voiceNotActiveTitle",
            notActiveHeading: "ionrift-resonance.config.integration.voiceNotActiveHeading",
            notActiveDesc: "ionrift-resonance.config.integration.voiceNotActiveDesc",
            updateTitle: "ionrift-resonance.config.integration.voiceUpdateTitle",
            updateDesc: "ionrift-resonance.config.integration.voiceUpdateDesc"
        })
    },
    {
        id: "tripwire",
        tabId: "tripwire",
        handlerProp: "tripwireIntegration",
        icon: "fas fa-dungeon",
        visibility: INTEGRATION_VISIBILITY.INCUBATING,
        flagKey: "TRIPWIRE_INCUBATION",
        IntegrationClass: TripwireIntegration,
        i18n: Object.freeze({
            tab: "ionrift-resonance.config.integration.tabTripwire",
            header: "ionrift-resonance.config.integration.headerTripwire",
            desc: "ionrift-resonance.config.integration.tripwireDesc",
            notActiveTitle: "ionrift-resonance.config.integration.tripwireNotActiveTitle",
            notActiveHeading: "ionrift-resonance.config.integration.tripwireNotActiveHeading",
            notActiveDesc: "ionrift-resonance.config.integration.tripwireNotActiveDesc",
            updateTitle: "ionrift-resonance.config.integration.tripwireUpdateTitle",
            updateDesc: "ionrift-resonance.config.integration.tripwireUpdateDesc"
        })
    },
    {
        id: "luminance",
        tabId: "luminance",
        handlerProp: "luminanceIntegration",
        icon: "fas fa-fire-flame-simple",
        visibility: INTEGRATION_VISIBILITY.INCUBATING,
        flagKey: "LUMINANCE_INCUBATION",
        IntegrationClass: LuminanceIntegration,
        i18n: Object.freeze({
            tab: "ionrift-resonance.config.integration.tabLuminance",
            header: "ionrift-resonance.config.integration.headerLuminance",
            desc: "ionrift-resonance.config.integration.luminanceDesc",
            notActiveTitle: "ionrift-resonance.config.integration.luminanceNotActiveTitle",
            notActiveHeading: "ionrift-resonance.config.integration.luminanceNotActiveHeading",
            notActiveDesc: "ionrift-resonance.config.integration.luminanceNotActiveDesc",
            updateTitle: "ionrift-resonance.config.integration.luminanceUpdateTitle",
            updateDesc: "ionrift-resonance.config.integration.luminanceUpdateDesc"
        })
    },
    {
        id: "qol",
        tabId: "qol",
        handlerProp: "qolIntegration",
        icon: "fas fa-clapperboard",
        visibility: INTEGRATION_VISIBILITY.INCUBATING,
        flagKey: "QOL_INCUBATION",
        IntegrationClass: QolIntegration,
        i18n: Object.freeze({
            tab: "ionrift-resonance.config.integration.tabQol",
            header: "ionrift-resonance.config.integration.headerQol",
            desc: "ionrift-resonance.config.integration.qolDesc",
            notActiveTitle: "ionrift-resonance.config.integration.qolNotActiveTitle",
            notActiveHeading: "ionrift-resonance.config.integration.qolNotActiveHeading",
            notActiveDesc: "ionrift-resonance.config.integration.qolNotActiveDesc",
            updateTitle: "ionrift-resonance.config.integration.qolUpdateTitle",
            updateDesc: "ionrift-resonance.config.integration.qolUpdateDesc"
        })
    },
    {
        id: "puzzles",
        tabId: "puzzles",
        handlerProp: "puzzlesIntegration",
        icon: "fas fa-puzzle-piece",
        visibility: INTEGRATION_VISIBILITY.INCUBATING,
        flagKey: "PUZZLES_INCUBATION",
        IntegrationClass: PuzzlesIntegration,
        i18n: Object.freeze({
            tab: "ionrift-resonance.config.integration.tabPuzzles",
            header: "ionrift-resonance.config.integration.headerPuzzles",
            desc: "ionrift-resonance.config.integration.puzzlesDesc",
            notActiveTitle: "ionrift-resonance.config.integration.puzzlesNotActiveTitle",
            notActiveHeading: "ionrift-resonance.config.integration.puzzlesNotActiveHeading",
            notActiveDesc: "ionrift-resonance.config.integration.puzzlesNotActiveDesc",
            updateTitle: "ionrift-resonance.config.integration.puzzlesUpdateTitle",
            updateDesc: "ionrift-resonance.config.integration.puzzlesUpdateDesc"
        })
    },
    {
        id: "director",
        tabId: "director",
        handlerProp: "directorIntegration",
        icon: "fas fa-compass",
        visibility: INTEGRATION_VISIBILITY.INCUBATING,
        flagKey: "DIRECTOR_INCUBATION",
        IntegrationClass: DirectorIntegration,
        i18n: Object.freeze({
            tab: "ionrift-resonance.config.integration.tabDirector",
            header: "ionrift-resonance.config.integration.headerDirector",
            desc: "ionrift-resonance.config.integration.directorDesc",
            notActiveTitle: "ionrift-resonance.config.integration.directorNotActiveTitle",
            notActiveHeading: "ionrift-resonance.config.integration.directorNotActiveHeading",
            notActiveDesc: "ionrift-resonance.config.integration.directorNotActiveDesc",
            updateTitle: "ionrift-resonance.config.integration.directorUpdateTitle",
            updateDesc: "ionrift-resonance.config.integration.directorUpdateDesc"
        })
    },
    {
        id: "curio",
        tabId: "curio",
        handlerProp: "curioIntegration",
        icon: "fas fa-beer-mug-empty",
        visibility: INTEGRATION_VISIBILITY.INCUBATING,
        flagKey: "CURIO_INCUBATION",
        IntegrationClass: CurioIntegration,
        i18n: Object.freeze({
            tab: "ionrift-resonance.config.integration.tabCurio",
            header: "ionrift-resonance.config.integration.headerCurio",
            desc: "ionrift-resonance.config.integration.curioDesc",
            notActiveTitle: "ionrift-resonance.config.integration.curioNotActiveTitle",
            notActiveHeading: "ionrift-resonance.config.integration.curioNotActiveHeading",
            notActiveDesc: "ionrift-resonance.config.integration.curioNotActiveDesc",
            updateTitle: "ionrift-resonance.config.integration.curioUpdateTitle",
            updateDesc: "ionrift-resonance.config.integration.curioUpdateDesc"
        })
    },
    {
        id: "tokenLife",
        tabId: "token-life",
        handlerProp: "tokenLifeIntegration",
        icon: "fas fa-dove",
        visibility: INTEGRATION_VISIBILITY.INCUBATING,
        flagKey: "TOKEN_LIFE_INCUBATION",
        IntegrationClass: TokenLifeIntegration,
        i18n: Object.freeze({
            tab: "ionrift-resonance.config.integration.tabTokenLife",
            header: "ionrift-resonance.config.integration.headerTokenLife",
            desc: "ionrift-resonance.config.integration.tokenLifeDesc",
            notActiveTitle: "ionrift-resonance.config.integration.tokenLifeNotActiveTitle",
            notActiveHeading: "ionrift-resonance.config.integration.tokenLifeNotActiveHeading",
            notActiveDesc: "ionrift-resonance.config.integration.tokenLifeNotActiveDesc",
            updateTitle: "ionrift-resonance.config.integration.tokenLifeUpdateTitle",
            updateDesc: "ionrift-resonance.config.integration.tokenLifeUpdateDesc"
        })
    }
]);

/**
 * Returns true when PUBLIC_PREVIEW mode is enabled via runtime flags, forcing
 * Resonance Calibration to render strictly as an unmodified public install.
 * @returns {boolean}
 */
export function isPublicPreviewMode() {
    if (globalThis.IONRIFT_DEV_FLAGS?.PUBLIC_PREVIEW !== undefined) {
        return Boolean(globalThis.IONRIFT_DEV_FLAGS.PUBLIC_PREVIEW);
    }
    if (globalThis.CONFIG?.ionrift?.flags?.PUBLIC_PREVIEW !== undefined) {
        return Boolean(globalThis.CONFIG.ionrift.flags.PUBLIC_PREVIEW);
    }
    return false;
}

function readExplicitFlagOverride(flagKey) {
    if (!flagKey) return undefined;
    if (globalThis.IONRIFT_DEV_FLAGS?.[flagKey] !== undefined) {
        return Boolean(globalThis.IONRIFT_DEV_FLAGS[flagKey]);
    }
    if (globalThis.CONFIG?.ionrift?.flags?.[flagKey] !== undefined) {
        return Boolean(globalThis.CONFIG.ionrift.flags[flagKey]);
    }
    return undefined;
}

/**
 * Determine whether an integration entry should be visible in Resonance Calibration.
 * @param {object} entry - Descriptor from INTEGRATION_REGISTRY
 * @returns {boolean}
 */
export function isIntegrationVisible(entry) {
    if (!entry?.IntegrationClass) return false;

    const explicit = readExplicitFlagOverride(entry.flagKey);
    if (explicit !== undefined) return explicit;

    if (entry.visibility === INTEGRATION_VISIBILITY.PUBLIC) {
        return true;
    }

    if (isPublicPreviewMode()) {
        return false;
    }

    if (entry.visibility === INTEGRATION_VISIBILITY.INSTALLED) {
        return Boolean(entry.IntegrationClass.isInstalled);
    }

    if (entry.visibility === INTEGRATION_VISIBILITY.INCUBATING) {
        const devtoolsActive = Boolean(globalThis.game?.modules?.get?.("ionrift-devtools")?.active);
        return Boolean(entry.IntegrationClass.isActive || devtoolsActive);
    }

    return false;
}

/**
 * Evaluate runtime status and visibility across all registered module integrations.
 * @returns {{ integrations: Record<string, any>, visibleEntries: Array<any> }}
 */
export function evaluateIntegrations() {
    const byId = {};
    const visibleEntries = [];

    for (const entry of INTEGRATION_REGISTRY) {
        const Cls = entry.IntegrationClass;
        const installed = Boolean(Cls.isInstalled);
        const active = Boolean(Cls.isActive);
        const compatible = Boolean(Cls.isCompatible);
        const version = Cls.version ?? null;
        const minVersion = Cls.MIN_VERSION ?? null;
        const visible = isIntegrationVisible(entry);

        const state = {
            id: entry.id,
            tabId: entry.tabId,
            icon: entry.icon,
            visibility: entry.visibility,
            visible,
            installed,
            active,
            compatible,
            version,
            minVersion,
            i18n: entry.i18n
        };

        byId[entry.id] = state;
        if (visible) {
            visibleEntries.push(state);
        }
    }

    const integrations = {
        hasVisible: visibleEntries.length > 0,
        hasActive: visibleEntries.some((s) => s.active),
        ...byId
    };

    return { integrations, visibleEntries };
}
