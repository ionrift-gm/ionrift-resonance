import { COMBAT_EVENTS } from "./combat.js";
import { SPELL_EVENTS } from "./spells.js";
import { WEAPON_EVENTS } from "./weapons.js";
import { MONSTER_EVENTS } from "./monsters.js";
import { SFX_EVENTS } from "./sfx.js";
import { SYSTEM_EVENTS } from "./systems.js";
import { ALIAS_EVENTS } from "./aliases.js";
import { MILESTONE_EVENTS } from "./milestones.js";
import { SPELL_VOCAL_EVENTS } from "./spellVocals.js";
import { QUIZ_NIGHT_EVENTS } from "./quizNight.js";
import { RESPITE_EVENTS } from "./respite.js";
import { CURSEWRIGHT_EVENTS } from "./cursewright.js";
import { VOICE_EVENTS } from "./voice.js";
import { TRIPWIRE_EVENTS } from "./tripwire.js";
import { LUMINANCE_EVENTS } from "./luminance.js";
import { WATERLINE_EVENTS } from "./waterline.js";
import { PUZZLES_EVENTS } from "./puzzles.js";
import { QOL_EVENTS } from "./qol.js";
import { DIRECTOR_EVENTS } from "./director.js";
import { CURIO_EVENTS } from "./curio.js";
import { TOKEN_LIFE_EVENTS } from "./tokenLife.js";

export const SOUND_EVENTS = {
    ...COMBAT_EVENTS,
    ...SPELL_EVENTS,
    ...WEAPON_EVENTS,
    ...MONSTER_EVENTS,
    ...SFX_EVENTS,
    ...SYSTEM_EVENTS,
    ...ALIAS_EVENTS,
    ...MILESTONE_EVENTS,
    ...SPELL_VOCAL_EVENTS,
    ...QUIZ_NIGHT_EVENTS,
    ...RESPITE_EVENTS,
    ...CURSEWRIGHT_EVENTS,
    ...VOICE_EVENTS,
    ...TRIPWIRE_EVENTS,
    ...LUMINANCE_EVENTS,
    ...WATERLINE_EVENTS,
    ...PUZZLES_EVENTS,
    ...QOL_EVENTS,
    ...DIRECTOR_EVENTS,
    ...CURIO_EVENTS,
    ...TOKEN_LIFE_EVENTS
};

export {
    COMBAT_EVENTS,
    SPELL_EVENTS,
    WEAPON_EVENTS,
    MONSTER_EVENTS,
    SFX_EVENTS,
    SYSTEM_EVENTS,
    ALIAS_EVENTS,
    MILESTONE_EVENTS,
    SPELL_VOCAL_EVENTS,
    QUIZ_NIGHT_EVENTS,
    RESPITE_EVENTS,
    CURSEWRIGHT_EVENTS,
    VOICE_EVENTS,
    TRIPWIRE_EVENTS,
    LUMINANCE_EVENTS,
    WATERLINE_EVENTS,
    PUZZLES_EVENTS,
    QOL_EVENTS,
    DIRECTOR_EVENTS,
    CURIO_EVENTS,
    TOKEN_LIFE_EVENTS
};
