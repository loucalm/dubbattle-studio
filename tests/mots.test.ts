import { describe, expect, it } from "vitest";
import { calerMots, decouperTexte, motsApresBornes, motsPublies, motsValides } from "../commun/mots.ts";
import { couperReplique, decalerRepliques, fusionnerPlusieurs, problemesRepliques } from "../commun/repliques.ts";
import type { Replique } from "../commun/types.ts";

const w = (mot: string, debut_ms: number, fin_ms: number) => ({ mot: " " + mot, debut_ms, fin_ms });

describe("temps des mots", () => {
  it("découpe le texte en mots, la ponctuation isolée reste avec le mot d'avant", () => {
    expect(decouperTexte(" Comment oses-tu ? Frappez ma BULMAAAA ! ")).toEqual(["Comment", "oses-tu ?", "Frappez", "ma", "BULMAAAA !"]);
    expect(decouperTexte("")).toEqual([]);
  });

  it("cale le texte corrigé sur Whisper, absorbe les mots en trop et devine les autres", () => {
    const whisper = [w("Frappez", 1000, 1600), w("ma", 1600, 1750), w("bulle,", 1750, 2200), w("maaaa", 2400, 6000), w("!", 6000, 7000)];
    const mots = calerMots("Mmmh, frappez ma BULMAAAA !", 500, 7200, whisper);
    expect(mots).toEqual([
      { debut_ms: 500, fin_ms: 1000, devine: true },
      { debut_ms: 1000, fin_ms: 1600 },
      { debut_ms: 1600, fin_ms: 1750 },
      { debut_ms: 1750, fin_ms: 7000 },
    ]);
    expect(motsValides({ debut_ms: 500, fin_ms: 7200, texte: "Mmmh, frappez ma BULMAAAA !", mots })).toBe(true);
  });

  it("des mots devinés serrés contre la fin ne se recouvrent pas", () => {
    // le dernier mot calé finit pile à la fin de la réplique : le mot deviné après lui n'a plus de place
    const whisper = [w("mon", 3380, 3560), w("ami", 3560, 3760), w("honoré", 3760, 4500), w("à", 4500, 5300)];
    const texte = "mon ami honoré à wakanda";
    const mots = calerMots(texte, 3380, 5260, whisper);
    expect(motsValides({ debut_ms: 3380, fin_ms: 5260, texte, mots })).toBe(true);
    expect(mots.at(-1)).toEqual({ debut_ms: 5259, fin_ms: 5260, devine: true });
  });

  it("sans transcription, répartit les mots au prorata des lettres", () => {
    expect(calerMots("ab abcd", 0, 600, [])).toEqual([
      { debut_ms: 0, fin_ms: 200, devine: true },
      { debut_ms: 200, fin_ms: 600, devine: true },
    ]);
  });

  it("vérifie qu'il y a un temps par mot, dans les bornes et dans l'ordre", () => {
    const r = { debut_ms: 0, fin_ms: 1000, texte: "un deux" };
    expect(motsValides({ ...r, mots: [{ debut_ms: 0, fin_ms: 400 }, { debut_ms: 400, fin_ms: 900 }] })).toBe(true);
    expect(motsValides({ ...r, mots: [{ debut_ms: 0, fin_ms: 400 }] })).toBe(false);
    expect(motsValides({ ...r, mots: [{ debut_ms: 0, fin_ms: 500 }, { debut_ms: 400, fin_ms: 900 }] })).toBe(false);
    expect(motsValides({ ...r, mots: [{ debut_ms: 0, fin_ms: 400 }, { debut_ms: 400, fin_ms: 1100 }] })).toBe(false);
  });

  it("suit les bornes : déplacée, la réplique emmène ses mots ; raccourcie, ils s'y tassent", () => {
    const mots = [{ debut_ms: 100, fin_ms: 400 }, { debut_ms: 500, fin_ms: 900 }];
    expect(motsApresBornes(mots, { debut_ms: 100, fin_ms: 1000 }, { debut_ms: 300, fin_ms: 1200 })).toEqual([
      { debut_ms: 300, fin_ms: 600 },
      { debut_ms: 700, fin_ms: 1100 },
    ]);
    expect(motsApresBornes(mots, { debut_ms: 100, fin_ms: 1000 }, { debut_ms: 200, fin_ms: 700 })).toEqual([
      { debut_ms: 200, fin_ms: 400 },
      { debut_ms: 500, fin_ms: 700 },
    ]);
  });

  it("ne publie que des mots valides, sans la marque « deviné »", () => {
    const r: Replique = { id: 1, personnage: "a", debut_ms: 0, fin_ms: 900, texte: "un deux", mots: [{ debut_ms: 0, fin_ms: 300, devine: true }, { debut_ms: 300, fin_ms: 800 }] };
    expect(motsPublies(r)).toEqual([{ debut_ms: 0, fin_ms: 300 }, { debut_ms: 300, fin_ms: 800 }]);
    expect(motsPublies({ ...r, texte: "un deux trois" })).toBeUndefined();
  });
});

describe("les mots suivent les répliques", () => {
  const a: Replique = { id: 1, personnage: "a", debut_ms: 0, fin_ms: 1000, texte: "un deux trois", mots: [
    { debut_ms: 0, fin_ms: 200 }, { debut_ms: 200, fin_ms: 500 }, { debut_ms: 600, fin_ms: 1000 },
  ] };
  const b: Replique = { id: 2, personnage: "a", debut_ms: 1200, fin_ms: 2000, texte: "quatre !", mots: [{ debut_ms: 1300, fin_ms: 1900 }] };

  it("coupe : les mots calés décident du partage du texte", () => {
    const res = couperReplique([a], 1, 550, 7)!;
    expect(res.repliques.map((r) => [r.texte, r.mots])).toEqual([
      ["un deux", [{ debut_ms: 0, fin_ms: 200 }, { debut_ms: 200, fin_ms: 500 }]],
      ["trois", [{ debut_ms: 600, fin_ms: 1000 }]],
    ]);
  });

  it("fusion : mots bout à bout ; perdus si une réplique n'en a pas", () => {
    const res = fusionnerPlusieurs([a, b], [1, 2], 1)!;
    expect(res.repliques[0].texte).toBe("un deux trois quatre !");
    expect(res.repliques[0].mots).toHaveLength(4);
    const sans = fusionnerPlusieurs([a, { ...b, mots: undefined }], [1, 2], 1)!;
    expect(sans.repliques[0].mots).toBeUndefined();
  });

  it("nouvelle découpe : les mots sont décalés avec la réplique", () => {
    const { repliques } = decalerRepliques([b], { entree_ms: 1000, sortie_ms: 5000 }, { entree_ms: 1200, sortie_ms: 5000 });
    expect(repliques[0].mots).toEqual([{ debut_ms: 1100, fin_ms: 1700 }]);
  });

  it("signale des mots qui ne correspondent plus au texte", () => {
    const pbs = problemesRepliques([{ ...a, texte: "un deux" }], 5000, [{ id: "a", nom: "A" }]);
    expect(pbs.map((p) => p.type)).toEqual(["mots"]);
  });
});
