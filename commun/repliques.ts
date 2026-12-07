import { effetsNormalises } from "./effets.ts";
import { decouperTexte, motsValides } from "./mots.ts";
import type { Decoupe, Personnage, Replique } from "./types.ts";

/** En dessous, une réplique est signalée comme trop courte pour être doublée confortablement. */
export const DUREE_MIN_REPLIQUE_MS = 400;

export type TypeProbleme =
  | "hors_plage"
  | "inversee"
  | "sans_personnage"
  | "sans_texte"
  | "trop_courte"
  | "chevauchement"
  | "mots";

export interface ProblemeReplique {
  replique: number;
  type: TypeProbleme;
  /** une erreur bloque la publication, une attention non */
  grave: boolean;
  message: string;
}

export function trierRepliques(repliques: Replique[]): Replique[] {
  return [...repliques].sort((a, b) => a.debut_ms - b.debut_ms || a.id - b.id);
}

/**
 * Nouvelle découpe : les répliques sont décalées pour rester sur les mêmes mots (fiche 7.6).
 * Celles qui sortent de la nouvelle plage sont gardées telles quelles et signalées : c'est
 * à l'auteur de les supprimer ou de les déplacer.
 */
export function decalerRepliques(
  repliques: Replique[],
  ancienne: Decoupe,
  nouvelle: Decoupe,
): { repliques: Replique[]; hors_plage: number[] } {
  const decalage = ancienne.entree_ms - nouvelle.entree_ms;
  const duree = nouvelle.sortie_ms - nouvelle.entree_ms;
  const hors_plage: number[] = [];
  const decalees = repliques.map((r) => {
    const d = { ...r, debut_ms: r.debut_ms + decalage, fin_ms: r.fin_ms + decalage };
    if (r.mots) d.mots = r.mots.map((m) => ({ ...m, debut_ms: m.debut_ms + decalage, fin_ms: m.fin_ms + decalage }));
    if (r.effets) d.effets = r.effets.map((e) => ({ ...e, debut_ms: e.debut_ms + decalage, fin_ms: e.fin_ms + decalage }));
    if (d.debut_ms < 0 || d.fin_ms > duree) hors_plage.push(r.id);
    return d;
  });
  return { repliques: decalees, hors_plage };
}

export function problemesRepliques(
  repliques: Replique[],
  duree_ms: number,
  personnages: Personnage[],
): ProblemeReplique[] {
  const problemes: ProblemeReplique[] = [];
  const ids = new Set(personnages.map((p) => p.id));
  const ajouter = (replique: number, type: TypeProbleme, grave: boolean, message: string) =>
    problemes.push({ replique, type, grave, message });

  for (const r of repliques) {
    if (r.fin_ms <= r.debut_ms) ajouter(r.id, "inversee", true, "La fin est avant le début.");
    else if (r.debut_ms < 0 || r.fin_ms > duree_ms) ajouter(r.id, "hors_plage", true, "Sort de la plage de l'extrait.");
    else if (r.fin_ms - r.debut_ms < DUREE_MIN_REPLIQUE_MS) {
      ajouter(r.id, "trop_courte", false, `Moins de ${DUREE_MIN_REPLIQUE_MS} ms : difficile à doubler.`);
    }
    if (!ids.has(r.personnage)) ajouter(r.id, "sans_personnage", true, "Aucun personnage attribué.");
    if (!r.texte.trim()) ajouter(r.id, "sans_texte", true, "Texte vide.");
    if (r.mots && !motsValides(r)) {
      ajouter(r.id, "mots", false, "Temps des mots à recaler : ils ne correspondent plus au texte ou aux bornes.");
    }
  }

  const triees = trierRepliques(repliques);
  for (let i = 0; i < triees.length; i++) {
    for (let j = i + 1; j < triees.length && triees[j].debut_ms < triees[i].fin_ms; j++) {
      const a = triees[i];
      const b = triees[j];
      ajouter(a.id, "chevauchement", false, `Chevauche la réplique ${b.id}.`);
      ajouter(b.id, "chevauchement", false, `Chevauche la réplique ${a.id}.`);
    }
  }
  return problemes;
}

/**
 * Fusionne la réplique `id` avec sa voisine dans le temps (la suivante, ou la précédente) :
 * une seule réplique de la plus petite borne de début à la plus grande borne de fin, textes mis bout à bout
 * dans l'ordre du temps. Elle garde l'id et le personnage de `id` ; la voisine disparaît (son id n'est
 * jamais réutilisé). Renvoie null s'il n'y a pas de voisine de ce côté.
 */
export function fusionnerRepliques(
  repliques: Replique[],
  id: number,
  sens: "suivante" | "precedente",
): { repliques: Replique[]; retiree: number } | null {
  const triees = trierRepliques(repliques);
  const i = triees.findIndex((r) => r.id === id);
  const voisine = i < 0 ? undefined : triees[sens === "suivante" ? i + 1 : i - 1];
  if (!voisine) return null;
  const res = fusionnerPlusieurs(repliques, [id, voisine.id], id)!;
  return { repliques: res.repliques, retiree: voisine.id };
}

/** Les répliques `ids` se suivent-elles dans l'ordre du temps, sans autre réplique entre elles ? */
export function sontConsecutives(repliques: Replique[], ids: number[]): boolean {
  const rangs = trierRepliques(repliques)
    .map((r, i) => (ids.includes(r.id) ? i : -1))
    .filter((i) => i >= 0);
  return rangs.length === new Set(ids).size && rangs.length > 0 && rangs.at(-1)! - rangs[0] === rangs.length - 1;
}

/**
 * Fusionne plusieurs répliques en une : bornes réunies, textes bout à bout dans l'ordre du temps.
 * Le résultat garde l'id et le personnage de `garder` ; les autres disparaissent (ids jamais réutilisés).
 * Elles n'ont pas besoin de se suivre : les répliques qui sont entre elles restent, et chevauchent alors la
 * réplique fusionnée (en attendant les trous, fiche 6.2). Null s'il y en a moins de deux.
 */
export function fusionnerPlusieurs(
  repliques: Replique[],
  ids: number[],
  garder: number,
): { repliques: Replique[]; retirees: number[] } | null {
  if (new Set(ids).size < 2 || !ids.includes(garder)) return null;
  const choisies = trierRepliques(repliques.filter((r) => ids.includes(r.id)));
  const base = choisies.find((r) => r.id === garder)!;
  const fusion: Replique = {
    ...base,
    debut_ms: Math.min(...choisies.map((r) => r.debut_ms)),
    fin_ms: Math.max(...choisies.map((r) => r.fin_ms)),
    texte: choisies
      .map((r) => r.texte.trim())
      .filter(Boolean)
      .join(" "),
  };
  if (choisies.every((r) => motsValides(r))) {
    fusion.mots = choisies.flatMap((r) => r.mots!.map((m) => ({ ...m })));
    if (!motsValides(fusion)) delete fusion.mots;
  } else delete fusion.mots;
  // les effets de chacune, bout à bout (ceux du même type qui se touchent ne font plus qu'un)
  const effets = effetsNormalises(choisies.flatMap((r) => r.effets ?? []), fusion);
  if (effets.length) fusion.effets = effets;
  else delete fusion.effets;
  const retirees = choisies.filter((r) => r.id !== garder).map((r) => r.id);
  return {
    repliques: repliques.filter((r) => !retirees.includes(r.id)).map((r) => (r.id === garder ? fusion : r)),
    retirees,
  };
}

/** Une coupe laisse au moins cette durée de chaque côté. */
export const MARGE_COUPE_MS = 100;

/**
 * Coupe la réplique `id` en deux à `instant_ms` : la première partie garde l'id, la seconde prend `nouvelId`,
 * avec le même personnage. Le texte est partagé entre les mots : d'après les mots horodatés de la
 * transcription quand on les a (combien tombent avant la coupe), sinon au prorata du temps.
 * Null si l'instant n'est pas à l'intérieur de la réplique (à MARGE_COUPE_MS près).
 */
export function couperReplique(
  repliques: Replique[],
  id: number,
  instant_ms: number,
  nouvelId: number,
  mots: { debut_ms: number; fin_ms: number }[] = [],
): { repliques: Replique[]; nouvelle: Replique } | null {
  const r = repliques.find((x) => x.id === id);
  const t = Math.round(instant_ms);
  if (!r || t < r.debut_ms + MARGE_COUPE_MS || t > r.fin_ms - MARGE_COUPE_MS) return null;
  if (motsValides(r)) {
    // les mots calés décident du partage : ceux dont le milieu est avant la coupe vont dans la première partie
    const textes = decouperTexte(r.texte);
    const k = r.mots!.filter((m) => (m.debut_ms + m.fin_ms) / 2 < t).length;
    const avant = r.mots!.slice(0, k).map((m) => ({ ...m, fin_ms: Math.min(m.fin_ms, t) }));
    const apres = r.mots!.slice(k).map((m) => ({ ...m, debut_ms: Math.max(m.debut_ms, t) }));
    const premiere: Replique = { ...r, fin_ms: t, texte: textes.slice(0, k).join(" "), mots: avant };
    const nouvelle: Replique = { ...r, id: nouvelId, debut_ms: t, texte: textes.slice(k).join(" "), mots: apres };
    for (const x of [premiere, nouvelle]) if (!motsValides(x)) delete x.mots;
    partagerEffets(r, premiere, nouvelle);
    return { repliques: [...repliques.map((x) => (x.id === id ? premiere : x)), nouvelle], nouvelle };
  }
  const morceaux = r.texte.trim().split(/\s+/).filter(Boolean);
  const milieu = (m: { debut_ms: number; fin_ms: number }) => (m.debut_ms + m.fin_ms) / 2;
  const dedans = mots.filter((m) => milieu(m) >= r.debut_ms && milieu(m) <= r.fin_ms);
  const part = dedans.length
    ? dedans.filter((m) => milieu(m) < t).length / dedans.length
    : (t - r.debut_ms) / (r.fin_ms - r.debut_ms);
  const k = Math.round(part * morceaux.length);
  const premiere: Replique = { ...r, fin_ms: t, texte: morceaux.slice(0, k).join(" ") };
  const nouvelle: Replique = { ...r, id: nouvelId, debut_ms: t, texte: morceaux.slice(k).join(" ") };
  delete premiere.mots;
  delete nouvelle.mots;
  partagerEffets(r, premiere, nouvelle);
  return { repliques: [...repliques.map((x) => (x.id === id ? premiere : x)), nouvelle], nouvelle };
}

/** À la coupe, chaque morceau garde la part des effets qui tombe dans ses bornes. */
function partagerEffets(r: Replique, premiere: Replique, nouvelle: Replique) {
  for (const x of [premiere, nouvelle]) {
    const effets = effetsNormalises(r.effets, x);
    if (effets.length) x.effets = effets;
    else delete x.effets;
  }
}

/** Plus grand id + 1, sans jamais redescendre sous le compteur du projet. */
export function prochainIdReplique(repliques: Replique[], compteur: number): number {
  const max = repliques.reduce((m, r) => Math.max(m, r.id), 0);
  return Math.max(compteur, max + 1);
}
