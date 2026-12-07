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

/** Plus courte plage gardée, en ms (en dessous, l'effet ne s'entendrait pas). */
export const DUREE_MIN_EFFET_MS = 20;

type Bornes = { debut_ms: number; fin_ms: number };

/**
 * Les effets rangés : dans les bornes, arrondis, sans plage trop courte, et deux plages du même type qui se
 * touchent ou se recouvrent réunies en une. Dans l'ordre du temps, puis du type.
 */
export function effetsNormalises(effets: readonly EffetReplique[] | undefined, bornes: Bornes): EffetReplique[] {
  const dedans = (effets ?? [])
    .map((e) => ({
      type: e.type,
      debut_ms: Math.round(Math.max(e.debut_ms, bornes.debut_ms)),
      fin_ms: Math.round(Math.min(e.fin_ms, bornes.fin_ms)),
    }))
    .filter((e) => TYPES_EFFET.includes(e.type) && e.fin_ms - e.debut_ms >= DUREE_MIN_EFFET_MS)
    .sort((a, b) => a.debut_ms - b.debut_ms || TYPES_EFFET.indexOf(a.type) - TYPES_EFFET.indexOf(b.type));
  const resultat: EffetReplique[] = [];
  for (const e of dedans) {
    const meme = resultat.findLast((x) => x.type === e.type);
    if (meme && e.debut_ms <= meme.fin_ms) meme.fin_ms = Math.max(meme.fin_ms, e.fin_ms);
    else resultat.push(e);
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
