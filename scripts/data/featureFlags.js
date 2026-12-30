/**
 * Feature Flags for Ionrift Resonance.
 * Allows gating experimental or unreleased features.
 */
export const FEATURE_FLAGS = {
    SPELL_VOCAL_LAYER: false,
    TRIPWIRE_INCUBATION: false,
    LUMINANCE_INCUBATION: false,
    QOL_INCUBATION: false,
    PUZZLES_INCUBATION: false,
    DIRECTOR_INCUBATION: false,
    CURIO_INCUBATION: false
};

/**
 * Flags that automatically enable in the local dev environment when `ionrift-devtools` is active,
 * while remaining disabled (hidden/unregistered) for production users unless explicitly overridden.
 */
const DEVTOOLS_INCUBATION_FLAGS = new Set([
    "TRIPWIRE_INCUBATION",
    "LUMINANCE_INCUBATION",
    "QOL_INCUBATION",
    "PUZZLES_INCUBATION",
    "DIRECTOR_INCUBATION",
    "CURIO_INCUBATION"
]);

const INCUBATION_FLAG_MODULES = {
    TRIPWIRE_INCUBATION: ["ionrift-tripwire"],
    LUMINANCE_INCUBATION: ["ionrift-luminance"],
    QOL_INCUBATION: ["ionrift-qol", "ionrift-director"],
    PUZZLES_INCUBATION: ["ionrift-puzzles"],
    DIRECTOR_INCUBATION: ["ionrift-director"],
    CURIO_INCUBATION: ["ionrift-curio"]
};

/**
 * Checks if a feature flag is enabled.
 * Allows runtime overrides via CONFIG.ionrift.flags or globalThis.IONRIFT_DEV_FLAGS,
 * and auto-enables incubation flags when `ionrift-devtools` or the target module is active.
 * @param {string} flag
 * @returns {boolean}
 */
export function isFeatureFlagEnabled(flag) {
    if (globalThis.IONRIFT_DEV_FLAGS?.[flag] !== undefined) {
        return !!globalThis.IONRIFT_DEV_FLAGS[flag];
    }
    if (globalThis.CONFIG?.ionrift?.flags?.[flag] !== undefined) {
        return !!globalThis.CONFIG.ionrift.flags[flag];
    }
    if (DEVTOOLS_INCUBATION_FLAGS.has(flag)) {
        if (globalThis.IONRIFT_DEV_FLAGS?.PUBLIC_PREVIEW || globalThis.CONFIG?.ionrift?.flags?.PUBLIC_PREVIEW) {
            return false;
        }
        if (globalThis.game?.modules?.get?.("ionrift-devtools")?.active) {
            return true;
        }
        const targetModules = INCUBATION_FLAG_MODULES[flag] || [];
        if (targetModules.some((modId) => globalThis.game?.modules?.get?.(modId)?.active)) {
            return true;
        }
    }
    return !!FEATURE_FLAGS[flag];
}
