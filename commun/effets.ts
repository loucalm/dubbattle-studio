// Effets sur la voix d'une réplique (fiche 6.2, 7.4 et 7.12) : l'auteur pose un effet (écho, réverbe, téléphone)
// sur une plage de la réplique, le jeu l'applique à la prise du joueur. Les plages suivent la réplique comme ses
// mots : déplacées avec elle, ramenées dans ses bornes, partagées à la coupe, mises bout à bout à la fusion.
import type { EffetReplique, TypeEffet } from "./types.ts";

export const TYPES_EFFET: TypeEffet[] = ["echo", "reverbe", "telephone"];

export const LIBELLES_EFFET: Record<TypeEffet, string> = {
  echo: "Écho",
  reverbe: "Réverbe",
  telephone: "Téléphone",
};

/**
 * Intensité quand elle n'est pas précisée (fiche 6.2) : écho et réverbe à 70 % (on peut les pousser), téléphone
 * à 100 % (la voix filtrée remplace entièrement la voix ; en dessous, un peu de voix normale reste).
 */
export const INTENSITE_DEFAUT: Record<TypeEffet, number> = { echo: 70, reverbe: 70, telephone: 100 };

/** Durée de la traîne après la plage, pour la dessiner (les mêmes valeurs que le rendu du jeu, shared/effets.ts). */
export const TRAINE_MS: Record<TypeEffet, number> = { echo: 1500, reverbe: 2400, telephone: 0 };

export const intensiteDe = (e: EffetReplique): number => e.intensite ?? INTENSITE_DEFAUT[e.type];

/** Plus courte plage gardée, en ms (en dessous, l'effet ne s'entendrait pas). */
export const DUREE_MIN_EFFET_MS = 20;

type Bornes = { debut_ms: number; fin_ms: number };

/**
 * Les effets rangés : dans les bornes, arrondis, intensité entre 0 et 100 (absente si c'est celle par défaut), sans
 * plage trop courte. Toutes les plages sont sur une seule piste, sans se chevaucher : deux plages du même type et de
 * même intensité qui se touchent ou se recouvrent ne font plus qu'une ; sinon, la seconde commence où finit la
 * première. Dans l'ordre du temps.
 */
export function effetsNormalises(effets: readonly EffetReplique[] | undefined, bornes: Bornes): EffetReplique[] {
  const dedans = (effets ?? [])
    .map((e) => {
      const r: EffetReplique = {
        type: e.type,
        debut_ms: Math.round(Math.max(e.debut_ms, bornes.debut_ms)),
        fin_ms: Math.round(Math.min(e.fin_ms, bornes.fin_ms)),
      };
      if (e.intensite !== undefined && TYPES_EFFET.includes(e.type)) {
        const i = Math.round(Math.min(100, Math.max(0, e.intensite)));
        if (i !== INTENSITE_DEFAUT[e.type]) r.intensite = i;
      }
      return r;
    })
    .filter((e) => TYPES_EFFET.includes(e.type) && e.fin_ms - e.debut_ms >= DUREE_MIN_EFFET_MS)
    .sort((a, b) => a.debut_ms - b.debut_ms || TYPES_EFFET.indexOf(a.type) - TYPES_EFFET.indexOf(b.type));
  const resultat: EffetReplique[] = [];
  for (const e of dedans) {
    const avant = resultat.at(-1);
    if (avant && e.debut_ms <= avant.fin_ms && avant.type === e.type && intensiteDe(avant) === intensiteDe(e))
      avant.fin_ms = Math.max(avant.fin_ms, e.fin_ms);
    else if (avant && e.debut_ms < avant.fin_ms) {
      // recouvrement (autre effet, ou autre intensité) : la plage d'avant garde son début, celle-ci commence après
      if (e.fin_ms - avant.fin_ms >= DUREE_MIN_EFFET_MS) resultat.push({ ...e, debut_ms: avant.fin_ms });
    } else resultat.push(e);
  }
  return resultat;
}

/** Les bornes de la réplique changent : déplacée d'un bloc, ses effets suivent ; sinon ils sont ramenés dedans. */
export function effetsApresBornes(effets: readonly EffetReplique[], avant: Bornes, apres: Bornes): EffetReplique[] {
  const decalage = apres.debut_ms - avant.debut_ms;
  const bloc = decalage === apres.fin_ms - avant.fin_ms;
  const deplaces = bloc ? effets.map((e) => ({ ...e, debut_ms: e.debut_ms + decalage, fin_ms: e.fin_ms + decalage })) : effets;
  return effetsNormalises(deplaces, apres);
}

/** Les effets publiés (repliques.json) : rangés dans la réplique, absents s'il n'y en a pas. */
export function effetsPublies(r: Bornes & { effets?: EffetReplique[] }): EffetReplique[] | undefined {
  const effets = effetsNormalises(r.effets, r);
  return effets.length ? effets : undefined;
}
