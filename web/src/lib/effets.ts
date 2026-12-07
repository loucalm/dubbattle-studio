// Écouter une réplique avec ses effets (fiche 6.2 et 7.4) : la voice de la réplique passe par le même rendu que
// la prise du joueur dans le jeu. COPIE du rendu du jeu (game/shared/effets.ts : REGLAGES_EFFETS, doseEffet ;
// game/web/src/lib/effets.ts : rendreEffets, porte, automatiser, reponsePiece) : changer un réglage ici ou là-bas,
// c'est le changer des deux côtés, sinon le Studio ne fait plus entendre ce que le jeu joue.
import { INTENSITE_DEFAUT, TRAINE_MS } from "../../../commun/effets.ts";
import type { EffetReplique, TypeEffet } from "../../../commun/types.ts";

const REGLAGES_EFFETS = {
  echo: { retard_s: 0.22, retour: 0.45, niveau: 0.55 },
  reverbe: { duree_s: 2.4, pre_retard_s: 0.02, niveau: 0.7 },
  telephone: { bas_hz: 400, haut_hz: 3000, niveau: 1.4 },
} as const;

/** Fondu au début et à la fin du segment, et à chaque bord de plage, comme dans le jeu (shared/rendu.ts). */
const FONDU_MS = 15;

interface PlageEffet {
  type: TypeEffet;
  debut_ms: number;
  fin_ms: number;
  dose: number;
}

function doseEffet(e: EffetReplique): number {
  const i = Math.min(100, Math.max(0, e.intensite ?? INTENSITE_DEFAUT[e.type]));
  return e.type === "telephone" ? i / 100 : i / INTENSITE_DEFAUT[e.type];
}

export interface EcouteEffets {
  /** toute la voice, alignée sur le temps de l'extrait, avec la réplique remplacée par son rendu (traîne comprise) */
  tampon: AudioBuffer;
  /** où arrêter l'écoute : fin de la réplique plus la traîne la plus longue */
  fin_ms: number;
}

type Bornes = { debut_ms: number; fin_ms: number };

/** La voice avec les effets de la réplique, ou null si aucun effet ne s'entend. */
export async function voiceAvecEffets(voice: AudioBuffer, r: Bornes, effets: readonly EffetReplique[] | undefined): Promise<EcouteEffets | null> {
  const sr = voice.sampleRate;
  const dureeVoice = (voice.length / sr) * 1000;
  const debut = Math.max(0, r.debut_ms);
  const fin = Math.min(dureeVoice, r.fin_ms);
  const segment = fin - debut;
  if (segment <= 0) return null;
  const plages: PlageEffet[] = (effets ?? [])
    .map((e) => ({ type: e.type, debut_ms: Math.max(0, e.debut_ms - debut), fin_ms: Math.min(segment, e.fin_ms - debut), dose: e.type in REGLAGES_EFFETS ? doseEffet(e) : 0 }))
    .filter((p) => p.type in REGLAGES_EFFETS && p.fin_ms > p.debut_ms && p.dose > 0);
  if (!plages.length) return null;
  const traine = Math.max(0, ...plages.map((p) => TRAINE_MS[p.type]));
  const duree_ms = segment + traine;
  const ctx = new OfflineAudioContext({ numberOfChannels: 2, sampleRate: sr, length: Math.ceil((duree_ms / 1000) * sr) });

  // La voix de la réplique, avec un fondu à chaque bout (comme une prise au montage)
  const f = Math.min(FONDU_MS / 1000, segment / 2000);
  const brute = ctx.createGain();
  brute.gain.setValueAtTime(0, 0);
  brute.gain.linearRampToValueAtTime(1, f);
  brute.gain.setValueAtTime(1, segment / 1000 - f);
  brute.gain.linearRampToValueAtTime(0, segment / 1000);
  const source = ctx.createBufferSource();
  source.buffer = voice;
  source.connect(brute);
  source.start(0, debut / 1000, segment / 1000);

  const voix = ctx.createGain();
  voix.connect(ctx.destination);
  const directe = ctx.createGain();
  brute.connect(directe).connect(voix);
  const telephone = plagesDe(plages, "telephone");
  if (telephone.length) {
    const reglage = REGLAGES_EFFETS.telephone;
    automatiser(directe.gain, telephone, 1, (p) => 1 - p.dose);
    let chaine: AudioNode = brute.connect(porte(ctx, telephone));
    for (const [type, frequence] of [["highpass", reglage.bas_hz], ["highpass", reglage.bas_hz], ["lowpass", reglage.haut_hz], ["lowpass", reglage.haut_hz]] as const) {
      const filtre = ctx.createBiquadFilter();
      filtre.type = type;
      filtre.frequency.value = frequence;
      filtre.Q.value = Math.SQRT1_2;
      chaine = chaine.connect(filtre);
    }
    const niveau = ctx.createGain();
    niveau.gain.value = reglage.niveau;
    chaine.connect(niveau).connect(voix);
  }

  const echo = plagesDe(plages, "echo");
  if (echo.length) {
    const reglage = REGLAGES_EFFETS.echo;
    const retard = ctx.createDelay(1);
    retard.delayTime.value = reglage.retard_s;
    const retour = ctx.createGain();
    retour.gain.value = reglage.retour;
    const niveau = ctx.createGain();
    niveau.gain.value = reglage.niveau;
    voix.connect(porte(ctx, echo)).connect(retard);
    retard.connect(retour).connect(retard);
    retard.connect(niveau).connect(ctx.destination);
  }

  const reverbe = plagesDe(plages, "reverbe");
  if (reverbe.length) {
    const reglage = REGLAGES_EFFETS.reverbe;
    const piece = ctx.createConvolver();
    piece.buffer = reponsePiece(ctx, reglage.duree_s, reglage.pre_retard_s);
    const niveau = ctx.createGain();
    niveau.gain.value = reglage.niveau;
    voix.connect(porte(ctx, reverbe)).connect(piece).connect(niveau).connect(ctx.destination);
  }

  const rendu = await ctx.startRendering();

  // Toute la voice, la réplique en moins (fondus inverses), puis le rendu posé par-dessus à partir du début de la réplique
  const sortie = new AudioBuffer({ numberOfChannels: 2, length: voice.length, sampleRate: sr });
  const i0 = Math.round((debut / 1000) * sr);
  const n = Math.round((segment / 1000) * sr);
  const nf = Math.max(1, Math.round(f * sr));
  for (let c = 0; c < 2; c++) {
    const d = sortie.getChannelData(c);
    d.set(voice.getChannelData(Math.min(c, voice.numberOfChannels - 1)));
    for (let k = 0; k < n && i0 + k < d.length; k++) {
      const enveloppe = Math.min(1, k / nf, (n - k) / nf);
      d[i0 + k] *= 1 - enveloppe;
    }
    const r = rendu.getChannelData(c);
    for (let k = 0; k < r.length && i0 + k < d.length; k++) d[i0 + k] += r[k];
  }
  return { tampon: sortie, fin_ms: Math.min(dureeVoice, fin + traine) };
}

function plagesDe(plages: PlageEffet[], type: TypeEffet): PlageEffet[] {
  return plages.filter((p) => p.type === type).sort((a, b) => a.debut_ms - b.debut_ms);
}

function porte(ctx: BaseAudioContext, plages: PlageEffet[]): GainNode {
  const noeud = ctx.createGain();
  automatiser(noeud.gain, plages, 0, (p) => p.dose);
  return noeud;
}

function automatiser(g: AudioParam, plages: PlageEffet[], dehors: number, valeur: (p: PlageEffet) => number) {
  const f = FONDU_MS / 1000;
  g.setValueAtTime(dehors, 0);
  for (const p of plages) {
    const dedans = valeur(p);
    const entree = Math.max(0, p.debut_ms / 1000 - f / 2);
    const sortie = Math.max(entree + f, p.fin_ms / 1000 - f / 2);
    g.setValueAtTime(dehors, entree);
    g.linearRampToValueAtTime(dedans, entree + f);
    g.setValueAtTime(dedans, sortie);
    g.linearRampToValueAtTime(dehors, sortie + f);
  }
}

function reponsePiece(ctx: BaseAudioContext, duree_s: number, pre_retard_s: number): AudioBuffer {
  const sr = ctx.sampleRate;
  const n = Math.ceil((duree_s + pre_retard_s) * sr);
  const ir = ctx.createBuffer(2, n, sr);
  let graine = 0x2f6b9a1d;
  const hasard = () => {
    // mulberry32
    graine = (graine + 0x6d2b79f5) | 0;
    let t = Math.imul(graine ^ (graine >>> 15), 1 | graine);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const debut = Math.floor(pre_retard_s * sr);
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c);
    for (let i = debut; i < n; i++) {
      const t = (i - debut) / sr;
      const attaque = Math.min(1, t / 0.005);
      d[i] = (hasard() * 2 - 1) * attaque * Math.exp((-6.9 * t) / duree_s);
    }
  }
  return ir;
}
