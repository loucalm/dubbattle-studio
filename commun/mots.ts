// Temps des mots d'une réplique, pour la bande rythmo du jeu (fiche 6.2, 7.4 et 7.12).
// Un mot = un morceau du texte entre deux espaces ; la ponctuation isolée (« ? », « ! ») reste avec le mot
// d'avant. Le texte n'est pas répété : `mots[i]` donne les temps du i-ème mot de `decouperTexte(texte)`.
import type { MotReplique, MotTranscrit, Replique } from "./types.ts";

/** Durée minimale d'un mot, en ms, quand on le glisse à la main. */
export const DUREE_MIN_MOT_MS = 30;

const normaliser = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]/g, "");

/** Les mots du texte, tels qu'ils sont calés : ponctuation isolée rattachée au mot d'avant. */
export function decouperTexte(texte: string): string[] {
  const mots: string[] = [];
  for (const morceau of texte.split(/\s+/).filter(Boolean)) {
    if (!normaliser(morceau) && mots.length) mots[mots.length - 1] += " " + morceau;
    else mots.push(morceau);
  }
  return mots;
}

/** Ressemblance entre un mot du texte et un mot de Whisper : 1 identiques, 0,6 même début (3 lettres ou plus). */
function ressemblance(a: string, b: string): number {
  a = normaliser(a);
  b = normaliser(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n >= 3 ? 0.6 : 0;
}

/**
 * Cale les mots du texte sur les mots horodatés de la transcription (Whisper), entre `debut` et `fin`.
 * Les deux suites sont alignées (programmation dynamique) ; un mot trouvé prend les temps de Whisper et absorbe
 * les mots de Whisper qui le suivent sans correspondance (« bulle, maaaa » pour « BULMAAAA »). Les mots non
 * trouvés sont répartis entre leurs voisins au prorata de leurs lettres, et marqués `devine`.
 */
export function calerMots(texte: string, debut: number, fin: number, transcrits: MotTranscrit[]): MotReplique[] {
  const mots = decouperTexte(texte);
  const n = mots.length;
  if (!n || fin <= debut) return [];
  const cands = transcrits
    .filter((m) => m.fin_ms > debut - 200 && m.debut_ms < fin + 200)
    .map((m) => ({ ...m, mot: m.mot.trim() }));
  const m = cands.length;

  const score = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      score[i][j] = Math.max(score[i - 1][j], score[i][j - 1], score[i - 1][j - 1] + ressemblance(mots[i - 1], cands[j - 1].mot));
    }
  }
  const lien: (number | null)[] = new Array(n).fill(null);
  for (let i = n, j = m; i > 0 && j > 0; ) {
    const s = ressemblance(mots[i - 1], cands[j - 1].mot);
    if (s > 0 && score[i][j] === score[i - 1][j - 1] + s) {
      lien[i - 1] = j - 1;
      i--;
      j--;
    } else if (score[i][j] === score[i - 1][j]) i--;
    else j--;
  }

  const temps: { d: number | null; f: number | null; devine: boolean }[] = mots.map((_, i) => {
    const j = lien[i];
    if (j === null) return { d: null, f: null, devine: true };
    // absorbe les mots de Whisper suivants restés sans correspondance, si le mot suivant du texte est calé
    const suivant = lien.slice(i + 1).find((x) => x !== null) ?? m;
    const finJ = i + 1 >= n || lien[i + 1] !== null ? suivant - 1 : j;
    return { d: cands[j].debut_ms, f: Math.max(...cands.slice(j, finJ + 1).map((c) => c.fin_ms)), devine: false };
  });

  // mots non trouvés : répartis entre les voisins calés, au prorata des lettres
  for (let i = 0; i < n; ) {
    if (temps[i].d !== null) {
      i++;
      continue;
    }
    let k = i;
    while (k < n && temps[k].d === null) k++;
    const a = i > 0 ? temps[i - 1].f! : debut;
    const b = k < n ? temps[k].d! : fin;
    const lettres = mots.slice(i, k).map((x) => Math.max(1, normaliser(x).length));
    const total = lettres.reduce((x, y) => x + y, 0);
    let t = a;
    for (let q = i; q < k; q++) {
      temps[q].d = t;
      t += (Math.max(0, b - a) * lettres[q - i]) / total;
      temps[q].f = t;
    }
    i = k;
  }

  // dans les bornes de la réplique, dans l'ordre, sans se recouvrir
  const resultat: MotReplique[] = [];
  let curseur = debut;
  for (let i = 0; i < n; i++) {
    const d = Math.round(Math.max(curseur, Math.min(temps[i].d!, fin)));
    const f = Math.round(Math.max(d + 1, Math.min(temps[i].f!, fin)));
    resultat.push(temps[i].devine ? { debut_ms: d, fin_ms: f, devine: true } : { debut_ms: d, fin_ms: f });
    curseur = f;
  }
  // des derniers mots poussés au-delà de la fin : on resserre depuis la fin, tant qu'ils débordent
  let limite = fin;
  for (let i = n - 1; i >= 0 && resultat[i].fin_ms > limite; i--) {
    resultat[i].fin_ms = limite;
    resultat[i].debut_ms = Math.min(resultat[i].debut_ms, limite - 1);
    limite = resultat[i].debut_ms;
  }
  return resultat;
}

/** Les temps des mots correspondent-ils au texte (un par mot), dans les bornes, dans l'ordre, sans se recouvrir ? */
export function motsValides(r: Pick<Replique, "debut_ms" | "fin_ms" | "texte" | "mots">): boolean {
  const mots = r.mots;
  if (!mots) return false;
  if (mots.length !== decouperTexte(r.texte).length || !mots.length) return false;
  let curseur = r.debut_ms;
  for (const m of mots) {
    if (!Number.isFinite(m.debut_ms) || !Number.isFinite(m.fin_ms)) return false;
    if (m.debut_ms < curseur || m.fin_ms <= m.debut_ms) return false;
    curseur = m.fin_ms;
  }
  return curseur <= r.fin_ms;
}

/**
 * Les bornes d'une réplique changent : déplacée d'un bloc, ses mots suivent ; étirée ou raccourcie, ses mots
 * sont ramenés dans les nouvelles bornes (ils s'y tassent s'il le faut).
 */
export function motsApresBornes(
  mots: MotReplique[],
  avant: { debut_ms: number; fin_ms: number },
  apres: { debut_ms: number; fin_ms: number },
): MotReplique[] {
  const decalage = apres.debut_ms - avant.debut_ms;
  if (decalage === apres.fin_ms - avant.fin_ms) {
    return mots.map((m) => ({ ...m, debut_ms: m.debut_ms + decalage, fin_ms: m.fin_ms + decalage }));
  }
  const n = mots.length;
  const resultat = mots.map((m) => ({ ...m }));
  // en avant : chaque mot commence au plus tôt au début (ou à la fin du précédent)
  let curseur = apres.debut_ms;
  for (const m of resultat) {
    m.debut_ms = Math.max(m.debut_ms, curseur);
    m.fin_ms = Math.max(m.fin_ms, m.debut_ms + 1);
    curseur = m.fin_ms;
  }
  // en arrière : chaque mot finit au plus tard à la fin (ou au début du suivant)
  curseur = apres.fin_ms;
  for (let i = n - 1; i >= 0; i--) {
    const m = resultat[i];
    m.fin_ms = Math.min(m.fin_ms, curseur);
    m.debut_ms = Math.min(m.debut_ms, m.fin_ms - 1);
    curseur = m.debut_ms;
  }
  return resultat;
}

/** Les mots publiés : seulement les temps, et seulement s'ils sont valides. */
export function motsPublies(r: Replique): { debut_ms: number; fin_ms: number }[] | undefined {
  if (!motsValides(r)) return undefined;
  return r.mots!.map((m) => ({ debut_ms: Math.round(m.debut_ms), fin_ms: Math.round(m.fin_ms) }));
}
