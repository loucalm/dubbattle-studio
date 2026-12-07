import { describe, expect, it } from "vitest";
import { effetsApresBornes, effetsNormalises, effetsPublies, intensiteDe } from "../commun/effets.ts";
import { couperReplique, decalerRepliques, fusionnerPlusieurs } from "../commun/repliques.ts";
import type { Replique } from "../commun/types.ts";

const bornes = { debut_ms: 1000, fin_ms: 5000 };

describe("effets sur la voix", () => {
  it("range les plages : dans la réplique, sans plage trop courte, sans chevauchement, le même effet réuni", () => {
    expect(
      effetsNormalises(
        [
          { type: "echo", debut_ms: 3000, fin_ms: 3500 },
          { type: "reverbe", debut_ms: 500, fin_ms: 1500.4 },
          { type: "echo", debut_ms: 3400, fin_ms: 6000 },
          { type: "telephone", debut_ms: 2000, fin_ms: 2010 },
          { type: "echo", debut_ms: 1200, fin_ms: 1300 },
        ],
        bornes,
      ),
    ).toEqual([
      // l'écho de 1200 à 1300 tombait dans la réverbe : une seule piste, il disparaît
      { type: "reverbe", debut_ms: 1000, fin_ms: 1500 },
      { type: "echo", debut_ms: 3000, fin_ms: 5000 },
    ]);
    expect(
      effetsNormalises(
        [
          { type: "telephone", debut_ms: 1000, fin_ms: 2500 },
          { type: "echo", debut_ms: 2000, fin_ms: 3000 },
          { type: "reverbe", debut_ms: 3000, fin_ms: 4000 },
        ],
        bornes,
      ),
    ).toEqual([
      { type: "telephone", debut_ms: 1000, fin_ms: 2500 },
      { type: "echo", debut_ms: 2500, fin_ms: 3000 },
      { type: "reverbe", debut_ms: 3000, fin_ms: 4000 },
    ]);
    expect(effetsPublies({ ...bornes })).toBeUndefined();
  });

  it("suivent la réplique déplacée, et sont ramenés dedans quand elle rétrécit", () => {
    const effets = [{ type: "echo" as const, debut_ms: 4000, fin_ms: 4800 }];
    expect(effetsApresBornes(effets, bornes, { debut_ms: 1500, fin_ms: 5500 })).toEqual([{ type: "echo", debut_ms: 4500, fin_ms: 5300 }]);
    expect(effetsApresBornes(effets, bornes, { debut_ms: 1000, fin_ms: 4500 })).toEqual([{ type: "echo", debut_ms: 4000, fin_ms: 4500 }]);
    expect(effetsApresBornes(effets, bornes, { debut_ms: 1000, fin_ms: 3000 })).toEqual([]);
  });

  it("sont partagés à la coupe, mis bout à bout à la fusion, décalés avec la découpe", () => {
    const r: Replique = {
      id: 1,
      personnage: "jack",
      ...bornes,
      texte: "un deux trois quatre",
      effets: [{ type: "reverbe", debut_ms: 2500, fin_ms: 3500 }],
    };
    const coupe = couperReplique([r], 1, 3000, 2)!;
    expect(coupe.repliques.map((x) => x.effets)).toEqual([
      [{ type: "reverbe", debut_ms: 2500, fin_ms: 3000 }],
      [{ type: "reverbe", debut_ms: 3000, fin_ms: 3500 }],
    ]);
    const refusion = fusionnerPlusieurs(coupe.repliques, [1, 2], 1)!;
    expect(refusion.repliques[0].effets).toEqual([{ type: "reverbe", debut_ms: 2500, fin_ms: 3500 }]);
    const decalees = decalerRepliques([r], { entree_ms: 10_000, sortie_ms: 20_000 }, { entree_ms: 9_000, sortie_ms: 20_000 });
    expect(decalees.repliques[0].effets).toEqual([{ type: "reverbe", debut_ms: 3500, fin_ms: 4500 }]);
  });

  it("garde l'intensité (bornée, absente si c'est celle par défaut) et ne réunit que des plages de même intensité", () => {
    expect(
      effetsNormalises(
        [
          { type: "reverbe", debut_ms: 1000, fin_ms: 2000, intensite: 140 },
          { type: "reverbe", debut_ms: 1800, fin_ms: 2600, intensite: 40 },
          { type: "echo", debut_ms: 3000, fin_ms: 3500, intensite: 70 },
          { type: "echo", debut_ms: 3500, fin_ms: 4000 },
        ],
        bornes,
      ),
    ).toEqual([
      { type: "reverbe", debut_ms: 1000, fin_ms: 2000, intensite: 100 },
      { type: "reverbe", debut_ms: 2000, fin_ms: 2600, intensite: 40 },
      { type: "echo", debut_ms: 3000, fin_ms: 4000 },
    ]);
    expect(intensiteDe({ type: "telephone", debut_ms: 0, fin_ms: 1 })).toBe(100);
    expect(intensiteDe({ type: "echo", debut_ms: 0, fin_ms: 1, intensite: 20 })).toBe(20);
  });
});
