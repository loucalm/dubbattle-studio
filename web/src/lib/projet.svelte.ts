// Le projet ouvert : son état complet, rechargé à chaque changement annoncé par le serveur, et l'historique de ses
// modifications pour annuler et rétablir (Ctrl + Z, Ctrl + Y).

import { api } from "./api.ts";
import { studio } from "./studio.svelte.ts";
import type { DetailProjet, ModificationProjet, Projet } from "../../../commun/types.ts";

/** Ce qu'on peut annuler : les champs du projet modifiables à la main (pas les tâches, ni la publication). */
const CHAMPS = ["piste_audio", "decoupe", "voice", "bed", "personnages", "repliques", "infos", "encodage"] as const;
/** Deux modifications des mêmes champs à moins de ce délai n'en font qu'une (frappe d'un texte, glissers rapprochés). */
const REGROUPER_MS = 1500;
/** Nombre de pas gardés. */
const PAS_MAX = 100;

interface Pas {
  avant: ModificationProjet;
  apres: ModificationProjet;
  quand: number;
}

const copie = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

function etat(p: Projet): ModificationProjet {
  const e: Record<string, unknown> = {};
  for (const c of CHAMPS) e[c] = copie(p[c]);
  return e as ModificationProjet;
}

/** Les champs qui diffèrent entre deux états, avec leur valeur avant et après. */
function difference(a: ModificationProjet, b: ModificationProjet): { avant: ModificationProjet; apres: ModificationProjet } | null {
  const avant: Record<string, unknown> = {};
  const apres: Record<string, unknown> = {};
  for (const c of CHAMPS) {
    if (JSON.stringify(a[c]) === JSON.stringify(b[c])) continue;
    avant[c] = a[c];
    apres[c] = b[c];
  }
  return Object.keys(avant).length ? { avant: avant as ModificationProjet, apres: apres as ModificationProjet } : null;
}

export class ProjetOuvert {
  detail = $state<DetailProjet | null>(null);
  erreur = $state<string | null>(null);
  /** message affiché brièvement après une action */
  notification = $state<{ texte: string; niveau: "ok" | "erreur" } | null>(null);
  private minuterie: ReturnType<typeof setTimeout> | null = null;
  private minuterieNotification: ReturnType<typeof setTimeout> | null = null;
  private desabonner: () => void;
  private passe = $state.raw<Pas[]>([]);
  private futur = $state.raw<Pas[]>([]);
  private occupe = false;
  /** Modifications en attente d'enregistrement dans une étape (texte en cours de frappe) : écrites avant d'annuler */
  private enAttente = new Set<() => Promise<void>>();
  /** Augmente à chaque annulation ou rétablissement : les étapes qui gardent une copie locale la reprennent */
  restaure = $state(0);

  constructor(readonly id: string) {
    this.desabonner = studio.surProjet((idChange) => {
      if (idChange === null || idChange === this.id) this.rechargerBientot();
    });
    void this.recharger();
  }

  get projet() {
    return this.detail?.projet ?? null;
  }

  async recharger(): Promise<void> {
    try {
      this.detail = await api.projet(this.id);
      this.erreur = null;
    } catch (e) {
      this.erreur = (e as Error).message;
    }
  }

  /** Plusieurs changements rapprochés (tâche qui avance) : un seul rechargement. */
  rechargerBientot(): void {
    if (this.minuterie) clearTimeout(this.minuterie);
    this.minuterie = setTimeout(() => void this.recharger(), 120);
  }

  get peutAnnuler() {
    return this.passe.length > 0;
  }
  get peutRetablir() {
    return this.futur.length > 0;
  }

  /** Une étape signale ses modifications pas encore envoyées, à écrire avant d'annuler ou de rétablir. */
  retenir(ecrire: () => Promise<void>): () => void {
    this.enAttente.add(ecrire);
    return () => this.enAttente.delete(ecrire);
  }

  async modifier(m: ModificationProjet, historique = true): Promise<boolean> {
    const avant = historique && this.projet ? etat(this.projet) : null;
    try {
      await api.modifier(this.id, m);
      await this.recharger();
      // Le pas garde tout ce qui a changé, y compris ce que le serveur en a déduit (répliques décalées par la découpe)
      const diff = avant && this.projet ? difference(avant, etat(this.projet)) : null;
      if (diff) this.noter(diff);
      return true;
    } catch (e) {
      this.notifier((e as Error).message, "erreur");
      return false;
    }
  }

  private noter({ avant, apres }: { avant: ModificationProjet; apres: ModificationProjet }): void {
    const maintenant = Date.now();
    const dernier = this.passe.at(-1);
    const memesChamps = (a: ModificationProjet, b: ModificationProjet) => Object.keys(a).sort().join() === Object.keys(b).sort().join();
    if (dernier && maintenant - dernier.quand < REGROUPER_MS && memesChamps(dernier.apres, apres)) {
      this.passe = [...this.passe.slice(0, -1), { avant: dernier.avant, apres, quand: maintenant }];
    } else {
      this.passe = [...this.passe, { avant, apres, quand: maintenant }].slice(-PAS_MAX);
    }
    this.futur = [];
  }

  /** Ctrl + Z : revient à l'état d'avant la dernière modification. */
  annuler(): Promise<void> {
    return this.parcourir("annuler");
  }

  /** Ctrl + Y : refait la dernière modification annulée. */
  retablir(): Promise<void> {
    return this.parcourir("retablir");
  }

  private async parcourir(sens: "annuler" | "retablir"): Promise<void> {
    if (this.occupe) return;
    this.occupe = true;
    try {
      await Promise.all([...this.enAttente].map((f) => f()));
      const pile = sens === "annuler" ? this.passe : this.futur;
      const pas = pile.at(-1);
      if (!pas) return;
      const ok = await this.modifier(sens === "annuler" ? pas.avant : pas.apres, false);
      if (!ok) return;
      if (sens === "annuler") {
        this.passe = this.passe.slice(0, -1);
        this.futur = [...this.futur, { ...pas, quand: 0 }];
      } else {
        this.futur = this.futur.slice(0, -1);
        this.passe = [...this.passe, { ...pas, quand: 0 }];
      }
      this.restaure++;
      this.notifier(sens === "annuler" ? "Annulé" : "Rétabli", "ok");
    } finally {
      this.occupe = false;
    }
  }

  /** Lance une action serveur en affichant son erreur éventuelle. */
  async action<T>(f: () => Promise<T>, succes?: string): Promise<T | null> {
    try {
      const r = await f();
      if (succes) this.notifier(succes, "ok");
      return r;
    } catch (e) {
      this.notifier((e as Error).message, "erreur");
      return null;
    }
  }

  notifier(texte: string, niveau: "ok" | "erreur"): void {
    this.notification = { texte, niveau };
    if (this.minuterieNotification) clearTimeout(this.minuterieNotification);
    this.minuterieNotification = setTimeout(() => (this.notification = null), niveau === "erreur" ? 8000 : 3000);
  }

  fermer(): void {
    this.desabonner();
    if (this.minuterie) clearTimeout(this.minuterie);
  }
}
