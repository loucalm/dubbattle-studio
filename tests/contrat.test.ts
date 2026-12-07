// Ce que le Studio publie doit valider les schémas de ../extraits/schema (le contrat avec le jeu).

import { describe, expect, it } from "vitest";
import { config } from "../server/config.ts";
import { chargerValideurs } from "../server/schemas.ts";
import {
  construireCatalogue,
  construireFabrication,
  construireInfo,
  construireRepliques,
  entreeCatalogue,
  messageCommit,
} from "../commun/publication.ts";
import { exempleProjet } from "./exemple-projet.ts";

describe("fichiers publiés", async () => {
  const valider = await chargerValideurs(config.dossierExtraits);
  const projet = exempleProjet();

  it("info.json respecte le schéma et ne garde que les personnages qui parlent", () => {
    const info = construireInfo(projet, 1);
    expect(valider("info", info)).toEqual([]);
    expect(info.personnages.map((p) => p.id)).toEqual(["jack", "rose"]);
    expect(info.duree_ms).toBe(42_000);
    expect(Object.keys(info).slice(0, 4)).toEqual(["id", "version_medias", "titre", "categorie"]);
  });

  it("repliques.json respecte le schéma, trié dans l'ordre du film", () => {
    const repliques = construireRepliques(projet);
    expect(valider("repliques", repliques)).toEqual([]);
    expect(repliques.repliques.map((r) => r.id)).toEqual([1, 2]);
  });

  it("repliques.json publie les temps des mots valides, sans la marque « deviné »", () => {
    const avecMots = exempleProjet();
    avecMots.repliques[1].mots = [
      { debut_ms: 3200, fin_ms: 4100, devine: true },
      { debut_ms: 4100, fin_ms: 4600 },
      { debut_ms: 4600, fin_ms: 6800 },
    ];
    avecMots.repliques[0].mots = [{ debut_ms: 8000, fin_ms: 9000 }]; // texte de deux mots : pas publié
    const repliques = construireRepliques(avecMots);
    expect(valider("repliques", repliques)).toEqual([]);
    expect(repliques.repliques[0].mots).toEqual([
      { debut_ms: 3200, fin_ms: 4100 },
      { debut_ms: 4100, fin_ms: 4600 },
      { debut_ms: 4600, fin_ms: 6800 },
    ]);
    expect(repliques.repliques[1].mots).toBeUndefined();
  });

  it("repliques.json publie les effets rangés dans la réplique, avec leur intensité", () => {
    const avecEffets = exempleProjet();
    const r = avecEffets.repliques[0];
    r.effets = [
      { type: "telephone", debut_ms: r.debut_ms - 500, fin_ms: r.debut_ms + 400 },
      { type: "echo", debut_ms: r.fin_ms - 300, fin_ms: r.fin_ms, intensite: 40 },
    ];
    const repliques = construireRepliques(avecEffets);
    expect(valider("repliques", repliques)).toEqual([]);
    const publiee = repliques.repliques.find((x) => x.id === r.id)!;
    expect(publiee.effets).toEqual([
      { type: "telephone", debut_ms: r.debut_ms, fin_ms: r.debut_ms + 400 },
      { type: "echo", debut_ms: r.fin_ms - 300, fin_ms: r.fin_ms, intensite: 40 },
    ]);
    expect(repliques.repliques.find((x) => x.id !== r.id)!.effets).toBeUndefined();
  });

  it("fabrication.json respecte le schéma", () => {
    const fabrication = construireFabrication(projet);
    expect(fabrication).not.toBeNull();
    expect(valider("fabrication", fabrication)).toEqual([]);
    expect(fabrication!.source.piste_audio).toBe(1);
    expect(fabrication!.voice).toEqual({ origine: "separation", moteur: "audio-separator", modele: "htdemucs_ft.yaml" });
  });

  it("fabrication.json accepte le son original comme voice et un silence comme bed", () => {
    const sansBed = { ...exempleProjet(), voice: { origine: "original" as const }, bed: { origine: "silence" as const } };
    const fabrication = construireFabrication(sansBed);
    expect(valider("fabrication", fabrication)).toEqual([]);
    expect([fabrication!.voice, fabrication!.bed]).toEqual([{ origine: "original" }, { origine: "silence" }]);
  });

  it("catalogue.json respecte le schéma", () => {
    const entree = entreeCatalogue(construireInfo(projet, 3), construireRepliques(projet));
    const catalogue = construireCatalogue([entree], new Date("2026-09-27T21:00:00.123Z"));
    expect(valider("catalogue", catalogue)).toEqual([]);
    expect(catalogue.genere_le).toBe("2026-09-27T21:00:00Z");
    expect(catalogue.extraits[0]).toMatchObject({ nb_personnages: 2, nb_repliques: 2, version_medias: 3 });
  });

  it("un schéma refuse un id avec des majuscules", () => {
    const info = { ...construireInfo(projet, 1), id: "Titanic" };
    expect(valider("info", info).length).toBeGreaterThan(0);
  });

  it("propose un message de commit clair", () => {
    const base = { nouveau: false, info: false, repliques: false, fabrication: false, medias: [] as string[] };
    expect(messageCommit("titanic-proue", { ...base, nouveau: true })).toBe("Ajout de titanic-proue");
    expect(messageCommit("titanic-proue", { ...base, repliques: true })).toBe("titanic-proue : répliques corrigées");
    expect(messageCommit("titanic-proue", { ...base, info: true, medias: ["thumbnail.webp"] })).toBe(
      "titanic-proue : infos modifiées, médias refaits (vignette)",
    );
  });
});
