// The bundled help files, imported statically like load.ts imports the catalog (no
// import.meta.glob: the api's tsup bundle can't handle it). One import per family, in NIST order.
import AC from '../data/help/AC.json';
import AT from '../data/help/AT.json';
import AU from '../data/help/AU.json';
import CM from '../data/help/CM.json';
import IA from '../data/help/IA.json';
import IR from '../data/help/IR.json';
import MA from '../data/help/MA.json';
import MP from '../data/help/MP.json';
import PS from '../data/help/PS.json';
import PE from '../data/help/PE.json';
import RA from '../data/help/RA.json';
import CA from '../data/help/CA.json';
import SC from '../data/help/SC.json';
import SI from '../data/help/SI.json';
import notes from '../data/help/notes.json';
import oftenFailed from '../data/help/often-failed.json';
import {
  HELP_BASELINE,
  parseHelp,
  type HelpIndex,
  type HelpSummary,
  type RequirementHelp,
} from './help';
import { loadCatalog } from './load';
import type { FamilyCode, RequirementId } from './types';

const FAMILY_FILES: Record<FamilyCode, unknown> = {
  AC,
  AT,
  AU,
  CM,
  IA,
  IR,
  MA,
  MP,
  PS,
  PE,
  RA,
  CA,
  SC,
  SI,
};

interface Loaded {
  index: HelpIndex;
  byId: Map<RequirementId, RequirementHelp>;
  oftenFailed: Set<RequirementId>;
}

let cached: Loaded | undefined;

function loaded(): Loaded {
  if (!cached) {
    const catalog = loadCatalog();
    const index = parseHelp(catalog, {
      families: catalog.families.map((f) => FAMILY_FILES[f.code]),
      oftenFailed,
      notes,
    });
    cached = {
      index,
      byId: new Map(index.families.flatMap((f) => f.entries.map((e) => [e.requirementId, e]))),
      oftenFailed: new Set(index.oftenFailed.ids),
    };
  }
  return cached;
}

/** The bundled help files, validated on first use and cached after. */
export function loadHelp(): HelpIndex {
  return loaded().index;
}

/** The help for exactly this id, or undefined while its family is not drafted (or the id is unknown). */
export function getHelp(id: RequirementId): RequirementHelp | undefined {
  return loaded().byId.get(id);
}

/** Whether the id is on the often-failed list; false for every other id, unknown ones included. */
export function isOftenFailed(id: RequirementId): boolean {
  return loaded().oftenFailed.has(id);
}

/** How much help there is and how much is reviewed; families with entries only, in NIST order. */
export function helpSummary(index: HelpIndex = loadHelp()): HelpSummary {
  const families = index.families
    .filter((f) => f.entries.length > 0)
    .map((f) => ({
      code: f.family,
      entries: f.entries.length,
      reviewed: f.entries.filter((e) => e.reviewedBy !== null).length,
    }));
  return {
    baseline: HELP_BASELINE,
    requirements: loadCatalog().requirements.length,
    withHelp: families.reduce((n, f) => n + f.entries, 0),
    reviewed: families.reduce((n, f) => n + f.reviewed, 0),
    families,
  };
}
