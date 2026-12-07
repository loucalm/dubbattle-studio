<script lang="ts">
  // Éditeur de répliques sur la forme d'onde de la voice, repris de la V2 (RegionEditor.tsx).
  // Glisser sur une zone vide : nouvelle réplique · glisser un bord : l'étirer · glisser le corps :
  // la déplacer · clic : la sélectionner (Ctrl ou Maj + clic : l'ajouter à la sélection) · clic droit :
  // menu d'actions · clic sur la règle : se placer. Ctrl + molette : zoom.
  // Sous la forme d'onde, les mots de la réplique choisie (bande rythmo) : glisser la frontière entre deux mots,
  // un bord, ou un mot entier (Alt + frontière : séparer deux mots collés) ; clic sur un mot : l'écouter.
  // Encore dessous, la ligne Effets de la réplique choisie : un couloir par effet (écho, réverbe, téléphone) ; glisser
  // dans un couloir pose une plage de cet effet, ses bords et son corps se déplacent, calés sur les mots (Alt : sans
  // aimant) ; clic : la choisir (ses propriétés sont dans le panneau). La traîne qui continue après est esquissée.
  import { onMount } from "svelte";
  import { picsTampon } from "../lib/outils.ts";
  import { couleurPersonnage } from "../../../commun/couleurs.ts";
  import { DUREE_MIN_EFFET_MS, intensiteDe, LIBELLES_EFFET, TRAINE_MS, TYPES_EFFET } from "../../../commun/effets.ts";
  import { decouperTexte, DUREE_MIN_MOT_MS, motsValides } from "../../../commun/mots.ts";
  import type { EffetReplique, MotReplique, Personnage, Replique, TypeEffet } from "../../../commun/types.ts";

  let {
    tampon,
    dureeMs,
    repliques,
    personnages,
    selection,
    selectionnees = [],
    position,
    enLecture,
    survol = true,
    onselect,
    onmenu,
    onchange,
    onfin,
    oncreate,
    onseek,
    onmots,
    onjouer,
    effetChoisi = null,
    oneffets,
    onchoisirEffet,
  }: {
    tampon: AudioBuffer | null;
    dureeMs: number;
    repliques: Replique[];
    personnages: Personnage[];
    selection: number | null;
    /** toutes les répliques sélectionnées (sélection multiple), dessinées en surbrillance */
    selectionnees?: number[];
    position: number;
    enLecture: boolean;
    /** montre la réplique sous la souris */
    survol?: boolean;
    /** ajouter : Ctrl ou Maj était enfoncé (ajout ou retrait de la sélection) */
    onselect: (id: number | null, ajouter?: boolean) => void;
    /** clic droit : la réplique sous la souris (ou null), l'instant visé et la position à l'écran */
    onmenu?: (id: number | null, ms: number, x: number, y: number) => void;
    onchange: (id: number, debut: number, fin: number) => void;
    /** fin d'un glisser : le moment d'enregistrer */
    onfin: () => void;
    oncreate: (debut: number, fin: number) => void;
    /** glisse : la tête de lecture est en train d'être déplacée à la souris */
    onseek: (ms: number, glisse?: boolean) => void;
    /** les temps des mots de la réplique ont été glissés à la main */
    onmots?: (id: number, mots: MotReplique[]) => void;
    /** clic sur un mot : l'écouter */
    onjouer?: (debut: number, fin: number) => void;
    /** rang de l'effet choisi dans les effets de la réplique choisie */
    effetChoisi?: number | null;
    /** les effets de la réplique ont été posés ou glissés (rangés par le parent à la fin du glisser, `onfin`) */
    oneffets?: (id: number, effets: EffetReplique[]) => void;
    onchoisirEffet?: (index: number | null) => void;
  } = $props();

  const HAUTEUR_ONDE = 190;
  const LIGNE_MOTS = 38;
  const COULOIR_EFFET = 14;
  const LIGNE_EFFETS = TYPES_EFFET.length * COULOIR_EFFET + 6;
  const Y_EFFETS = HAUTEUR_ONDE + LIGNE_MOTS;
  const HAUTEUR = Y_EFFETS + LIGNE_EFFETS;
  const AIMANT_PX = 8;
  const REGLE = 22;
  const MIN_MS = 120;
  const POIGNEE_PX = 7;
  const SEUIL_PX = 3;
  const PX_S_MIN = 4;
  const PX_S_MAX = 600;
  const LARGEUR_MAX = 20_000;

  let enveloppe = $state<HTMLDivElement | null>(null);
  let defilement: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let survolee = $state<{ id: number; x: number; y: number } | null>(null);
  const repliqueSurvolee = $derived(survolee ? repliques.find((r) => r.id === survolee!.id) ?? null : null);
  let largeurVue = $state(800);
  let pxParS = $state(40);
  let ajuste = false;
  let provisoire = $state<{ debut: number; fin: number } | null>(null);

  const largeur = $derived(Math.min(LARGEUR_MAX, Math.max(largeurVue, Math.round((dureeMs / 1000) * pxParS))));
  const pxParMs = $derived(largeur / Math.max(1, dureeMs));
  const versX = (ms: number) => ms * pxParMs;
  const borner = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

  const couleur = (id: string) => couleurPersonnage(personnages.findIndex((p) => p.id === id));

  /** Couloirs : les répliques qui se chevauchent sont dessinées l'une sous l'autre. */
  const couloirs = $derived.by(() => {
    const triees = [...repliques].sort((a, b) => a.debut_ms - b.debut_ms);
    const fins: number[] = [];
    const resultat = new Map<number, number>();
    for (const r of triees) {
      let c = fins.findIndex((f) => f <= r.debut_ms + 1);
      if (c === -1) {
        c = fins.length;
        fins.push(r.fin_ms);
      } else fins[c] = r.fin_ms;
      resultat.set(r.id, c);
    }
    return { parId: resultat, nombre: Math.max(1, fins.length) };
  });

  /** La réplique dont on montre les mots : la réplique choisie, seule. */
  const motsChoisie = $derived.by(() => {
    if (selection === null || selectionnees.length > 1) return null;
    const r = repliques.find((x) => x.id === selection);
    if (!r) return null;
    return { r, textes: decouperTexte(r.texte), valides: motsValides(r) };
  });

  const pics = $derived(tampon ? picsTampon(tampon, Math.min(8000, Math.max(400, Math.round(largeur / 2)))) : null);

  function dessiner() {
    const ctx = canvas?.getContext("2d");
    if (!ctx) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = largeur * ratio;
    canvas.height = HAUTEUR * ratio;
    canvas.style.width = `${largeur}px`;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.fillStyle = "#0e0d0c";
    ctx.fillRect(0, 0, largeur, HAUTEUR);
    ctx.fillStyle = "#191715";
    ctx.fillRect(0, 0, largeur, REGLE);

    // règle
    const pas = [50, 100, 250, 500, 1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000];
    const intervalle = pas.find((p) => p * pxParMs >= 74) ?? 120_000;
    ctx.font = "11px Segoe UI, system-ui, sans-serif";
    ctx.textBaseline = "middle";
    for (let t = 0; t <= dureeMs; t += intervalle) {
      const x = Math.round(versX(t)) + 0.5;
      ctx.strokeStyle = "#2a2723";
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, HAUTEUR);
      ctx.stroke();
      ctx.fillStyle = "#8a8378";
      ctx.fillText(intervalle < 1000 ? (t / 1000).toFixed(2) : `${Math.floor(t / 60000) > 0 ? `${Math.floor(t / 60000)}:${String(Math.round((t % 60000) / 1000)).padStart(2, "0")}` : `${t / 1000}s`}`, x + 4, REGLE / 2);
    }

    // forme d'onde de la voice
    if (pics) {
      const milieu = REGLE + (HAUTEUR_ONDE - REGLE) / 2;
      const amplitude = (HAUTEUR_ONDE - REGLE) / 2 - 6;
      const l = largeur / pics.length;
      ctx.fillStyle = "#6f685c";
      for (let i = 0; i < pics.length; i++) {
        const h = Math.max(1, Math.sqrt(pics[i]) * amplitude);
        ctx.fillRect(i * l, milieu - h, Math.max(0.8, l - 0.4), h * 2);
      }
    }

    // répliques
    const hauteurCouloir = (HAUTEUR_ONDE - REGLE) / couloirs.nombre;
    for (const r of repliques) {
      if (r.fin_ms <= 0 || r.debut_ms >= dureeMs) continue;
      const c = couloirs.parId.get(r.id) ?? 0;
      const x0 = versX(r.debut_ms);
      const x1 = versX(r.fin_ms);
      const w = Math.max(1, x1 - x0);
      const y0 = REGLE + c * hauteurCouloir;
      const teinte = couleur(r.personnage);
      const choisie = r.id === selection || selectionnees.includes(r.id);
      ctx.fillStyle = teinte;
      ctx.globalAlpha = choisie ? 0.34 : 0.17;
      ctx.fillRect(x0, y0, w, hauteurCouloir);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = teinte;
      ctx.lineWidth = choisie ? 2 : 1;
      ctx.strokeRect(x0 + 0.5, y0 + 0.5, w - 1, hauteurCouloir - 1);
      ctx.lineWidth = 1;
      ctx.globalAlpha = choisie ? 1 : 0.7;
      ctx.fillRect(x0, y0, 3, hauteurCouloir);
      ctx.fillRect(x1 - 3, y0, 3, hauteurCouloir);
      ctx.globalAlpha = 1;
      if (w > 40) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0 + 5, y0, w - 10, hauteurCouloir);
        ctx.clip();
        ctx.textBaseline = "top";
        ctx.fillStyle = "#efeae0";
        ctx.font = "600 12px Segoe UI, system-ui, sans-serif";
        const nom = personnages.find((p) => p.id === r.personnage)?.nom ?? "?";
        ctx.fillText(`${r.id} · ${nom}`, x0 + 6, y0 + 4);
        if (r.texte && hauteurCouloir > 34) {
          ctx.font = "11.5px Segoe UI, system-ui, sans-serif";
          ctx.fillStyle = "#cfc8ba";
          ctx.fillText(r.texte, x0 + 6, y0 + 20);
        }
        ctx.restore();
      }
    }

    if (provisoire) {
      const a = versX(Math.min(provisoire.debut, provisoire.fin));
      const b = versX(Math.max(provisoire.debut, provisoire.fin));
      ctx.fillStyle = "rgba(212, 173, 90, 0.3)";
      ctx.fillRect(a, REGLE, Math.max(1, b - a), HAUTEUR_ONDE - REGLE);
    }

    dessinerMots(ctx);
    dessinerEffets(ctx);

    // tête de lecture, avec sa poignée dans la règle (on peut l'attraper)
    const xp = Math.round(versX(position)) + 0.5;
    ctx.strokeStyle = "#f4efe6";
    ctx.beginPath();
    ctx.moveTo(xp, 0);
    ctx.lineTo(xp, HAUTEUR);
    ctx.stroke();
    ctx.fillStyle = "#f4efe6";
    ctx.beginPath();
    ctx.moveTo(xp - 6, 0);
    ctx.lineTo(xp + 6, 0);
    ctx.lineTo(xp + 6, 7);
    ctx.lineTo(xp, 13);
    ctx.lineTo(xp - 6, 7);
    ctx.closePath();
    ctx.fill();
  }

  function dessinerMots(ctx: CanvasRenderingContext2D) {
    const y0 = HAUTEUR_ONDE;
    ctx.fillStyle = "#151311";
    ctx.fillRect(0, y0, largeur, LIGNE_MOTS);
    ctx.fillStyle = "#2a2723";
    ctx.fillRect(0, y0, largeur, 1);
    const m = motsChoisie;
    const vue = defilement ? { a: defilement.scrollLeft, l: defilement.clientWidth } : { a: 0, l: largeur };
    const consigne = (texte: string, x: number) => {
      ctx.fillStyle = "#8a8378";
      ctx.font = "italic 12px Segoe UI, system-ui, sans-serif";
      ctx.textBaseline = "middle";
      ctx.fillText(texte, x, y0 + LIGNE_MOTS / 2);
    };
    if (!m) {
      consigne("Mots : choisis une réplique pour voir et caler ses mots (bande rythmo).", vue.a + 10);
      return;
    }
    const x0r = versX(m.r.debut_ms);
    if (!m.r.mots?.length) {
      consigne("Mots pas encore calés : « Caler les mots » dans le panneau.", Math.max(vue.a + 10, x0r + 4));
      return;
    }
    const teinte = couleur(m.r.personnage);
    ctx.textBaseline = "middle";
    m.r.mots.forEach((mot, i) => {
      const a = versX(mot.debut_ms);
      const b = versX(mot.fin_ms);
      const w = Math.max(1, b - a);
      const actif = position >= mot.debut_ms && position < mot.fin_ms;
      ctx.fillStyle = teinte;
      ctx.globalAlpha = actif ? 0.55 : 0.26;
      ctx.fillRect(a, y0 + 5, w, LIGNE_MOTS - 10);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = m.valides ? teinte : "#d9665b";
      ctx.strokeRect(a + 0.5, y0 + 5.5, w - 1, LIGNE_MOTS - 11);
      if (mot.devine) {
        ctx.strokeStyle = "#e9635f";
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(a + 2, y0 + LIGNE_MOTS - 3.5);
        ctx.lineTo(b - 2, y0 + LIGNE_MOTS - 3.5);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (w > 8) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(a + 2, y0, w - 4, LIGNE_MOTS);
        ctx.clip();
        ctx.fillStyle = "#efeae0";
        ctx.font = "600 12px Segoe UI, system-ui, sans-serif";
        ctx.fillText(m.textes[i] ?? "?", a + 4, y0 + LIGNE_MOTS / 2);
        ctx.restore();
      }
    });
  }

  /** Couleur d'un effet, prise dans les variables de style (tokens.css) */
  const couleurEffet = (type: TypeEffet) =>
    getComputedStyle(document.documentElement).getPropertyValue(`--effet-${type}`).trim() || "#b07cd8";
  const yCouloir = (type: TypeEffet) => Y_EFFETS + 4 + TYPES_EFFET.indexOf(type) * COULOIR_EFFET;

  function dessinerEffets(ctx: CanvasRenderingContext2D) {
    ctx.fillStyle = "#121110";
    ctx.fillRect(0, Y_EFFETS, largeur, LIGNE_EFFETS);
    ctx.fillStyle = "#2a2723";
    ctx.fillRect(0, Y_EFFETS, largeur, 1);
    const vue = defilement ? { a: defilement.scrollLeft, l: defilement.clientWidth } : { a: 0, l: largeur };
    const r = motsChoisie?.r;
    ctx.textBaseline = "middle";
    ctx.font = "11px Segoe UI, system-ui, sans-serif";
    if (!r) {
      ctx.fillStyle = "#8a8378";
      ctx.font = "italic 12px Segoe UI, system-ui, sans-serif";
      ctx.fillText("Effets : choisis une réplique pour poser écho, réverbe ou téléphone.", vue.a + 10, Y_EFFETS + LIGNE_EFFETS / 2);
      return;
    }
    // la réplique, où l'on peut poser des effets
    const xa = versX(r.debut_ms);
    const xb = versX(r.fin_ms);
    ctx.fillStyle = "#1c1a17";
    ctx.fillRect(xa, Y_EFFETS + 1, xb - xa, LIGNE_EFFETS - 1);
    for (const type of TYPES_EFFET) {
      const y = yCouloir(type);
      ctx.fillStyle = "#24211d";
      ctx.fillRect(xa, y + COULOIR_EFFET - 2, xb - xa, 1);
    }
    (r.effets ?? []).forEach((e, i) => {
      const c = couleurEffet(e.type);
      const y = yCouloir(e.type);
      const h = COULOIR_EFFET - 3;
      const x0 = versX(e.debut_ms);
      const x1 = versX(e.fin_ms);
      const force = intensiteDe(e) / 100;
      // la traîne : l'effet continue de sonner après la plage, en s'éteignant
      if (TRAINE_MS[e.type] > 0 && force > 0) {
        const xt = versX(e.fin_ms + TRAINE_MS[e.type]);
        const degrade = ctx.createLinearGradient(x1, 0, xt, 0);
        degrade.addColorStop(0, c);
        degrade.addColorStop(1, "transparent");
        ctx.globalAlpha = 0.25 + 0.35 * force;
        ctx.fillStyle = degrade;
        ctx.fillRect(x1, y + 2, xt - x1, h - 4);
      }
      ctx.globalAlpha = 0.3 + 0.6 * force;
      ctx.fillStyle = c;
      ctx.fillRect(x0, y, Math.max(2, x1 - x0), h);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = i === effetChoisi ? "#f4efe6" : c;
      ctx.lineWidth = i === effetChoisi ? 1.5 : 1;
      ctx.strokeRect(x0 + 0.5, y + 0.5, Math.max(1, x1 - x0 - 1), h - 1);
      ctx.lineWidth = 1;
      if (x1 - x0 > 60) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0 + 2, y, x1 - x0 - 4, h);
        ctx.clip();
        ctx.fillStyle = "#121110";
        ctx.fillText(`${LIBELLES_EFFET[e.type]} ${intensiteDe(e)} %`, x0 + 4, y + h / 2 + 0.5);
        ctx.restore();
      }
    });
    // le nom des couloirs, au bord gauche de la vue, sauf là où une plage l'affiche déjà
    const xl = Math.max(vue.a + 4, xa - 72);
    for (const type of TYPES_EFFET) {
      if ((r.effets ?? []).some((e) => e.type === type && versX(e.debut_ms) < xl + 64 && versX(e.fin_ms) > xl - 2)) continue;
      ctx.fillStyle = couleurEffet(type);
      ctx.globalAlpha = 0.75;
      ctx.fillText(LIBELLES_EFFET[type], xl, yCouloir(type) + (COULOIR_EFFET - 3) / 2 + 0.5);
    }
    ctx.globalAlpha = 1;
  }

  $effect(() => {
    void [effetChoisi, motsChoisie, pics, largeur, repliques, personnages, selection, selectionnees, position, provisoire, couloirs];
    dessiner();
  });

  // la vue suit la tête de lecture
  $effect(() => {
    if (!enLecture || !defilement) return;
    const x = versX(position);
    if (x < defilement.scrollLeft + 30 || x > defilement.scrollLeft + defilement.clientWidth - 30) {
      defilement.scrollLeft = x - defilement.clientWidth * 0.25;
    }
  });

  onMount(() => {
    const ro = new ResizeObserver(() => {
      largeurVue = defilement.clientWidth;
      if (!ajuste && dureeMs > 0) {
        pxParS = borner(largeurVue / (dureeMs / 1000), PX_S_MIN, PX_S_MAX);
        ajuste = true;
      }
    });
    ro.observe(defilement);
    return () => ro.disconnect();
  });

  // ---- zoom ----
  function zoomer(facteur: number, ecranX?: number) {
    const sx = ecranX ?? defilement.clientWidth / 2;
    const ancreMs = (defilement.scrollLeft + sx) / pxParMs;
    pxParS = borner(pxParS * facteur, PX_S_MIN, PX_S_MAX);
    requestAnimationFrame(() => (defilement.scrollLeft = ancreMs * pxParMs - sx));
  }
  export function zoomAvant() {
    zoomer(1.6);
  }
  export function zoomArriere() {
    zoomer(1 / 1.6);
  }
  export function toutVoir() {
    pxParS = borner(largeurVue / Math.max(0.5, dureeMs / 1000), PX_S_MIN, PX_S_MAX);
    requestAnimationFrame(() => (defilement.scrollLeft = 0));
  }
  /** Fait défiler (et zoome si besoin) pour montrer une réplique. */
  export function montrer(id: number) {
    const r = repliques.find((x) => x.id === id);
    if (!r || !defilement) return;
    if ((r.fin_ms - r.debut_ms) * pxParMs < 90) {
      pxParS = borner(120 / Math.max(0.05, (r.fin_ms - r.debut_ms) / 1000), PX_S_MIN, PX_S_MAX);
    }
    requestAnimationFrame(() => (defilement.scrollLeft = ((r.debut_ms + r.fin_ms) / 2) * pxParMs - defilement.clientWidth / 2));
  }

  // ---- souris ----
  type Mode =
    | "rien" | "tete" | "deplacer" | "gauche" | "droite" | "creer"
    | "frontiere" | "separer" | "motGauche" | "motDroite" | "mot"
    | "effetCreer" | "effetGauche" | "effetDroite" | "effetDeplacer";
  const MODES_MOTS: Mode[] = ["frontiere", "separer", "motGauche", "motDroite", "mot"];
  const MODES_EFFETS: Mode[] = ["effetCreer", "effetGauche", "effetDroite", "effetDeplacer"];
  /** Glisser dans la ligne Effets : l'effet touché (son rang), son couloir, ses temps au départ */
  let glisseEffet: { index: number; type: TypeEffet; debut: number; fin: number } = { index: -1, type: "echo", debut: 0, fin: 0 };
  let glisse = { mode: "rien" as Mode, id: null as number | null, mot: -1, prise: 0, depart: 0, x0: 0, bouge: false };

  /** Dans la ligne des mots : frontière entre deux mots collés, bord d'un mot, ou mot entier. */
  function toucherMot(t: number, tolerance: number): { mode: Mode; id: number | null; mot: number } {
    const rien = { mode: "rien" as Mode, id: null, mot: -1 };
    const m = motsChoisie;
    if (!m?.r.mots?.length) return rien;
    const mots = m.r.mots;
    let meilleur: { mode: Mode; mot: number; distance: number } | null = null;
    const proposer = (mode: Mode, mot: number, distance: number) => {
      if (distance <= tolerance && (!meilleur || distance < meilleur.distance)) meilleur = { mode, mot, distance };
    };
    mots.forEach((mot, i) => {
      const colle = i > 0 && Math.abs(mots[i - 1].fin_ms - mot.debut_ms) <= 2;
      proposer(colle ? "frontiere" : "motGauche", i, Math.abs(t - mot.debut_ms));
      if (!(i < mots.length - 1 && Math.abs(mots[i + 1].debut_ms - mot.fin_ms) <= 2)) proposer("motDroite", i, Math.abs(t - mot.fin_ms));
    });
    // (TypeScript ne voit pas l'affectation faite dans `proposer`)
    const trouve = meilleur as { mode: Mode; mot: number } | null;
    if (trouve) return { mode: trouve.mode, id: m.r.id, mot: trouve.mot };
    const i = mots.findIndex((mot) => t > mot.debut_ms && t < mot.fin_ms);
    return i >= 0 ? { mode: "mot", id: m.r.id, mot: i } : rien;
  }

  /** Nouveaux temps des mots pendant un glisser dans la ligne des mots. */
  function glisserMot(t: number) {
    const m = motsChoisie;
    if (!m?.r.mots) return;
    const mots = m.r.mots.map((x) => ({ ...x }));
    const i = glisse.mot;
    const cur = mots[i];
    if (!cur) return;
    const avant = i > 0 ? mots[i - 1].fin_ms : m.r.debut_ms;
    const apres = i < mots.length - 1 ? mots[i + 1].debut_ms : m.r.fin_ms;
    const MIN = DUREE_MIN_MOT_MS;
    t = Math.round(t);
    if (glisse.mode === "frontiere") {
      const prec = mots[i - 1];
      const v = borner(t, prec.debut_ms + MIN, cur.fin_ms - MIN);
      prec.fin_ms = v;
      cur.debut_ms = v;
      delete prec.devine;
    } else if (glisse.mode === "separer") {
      // Alt + frontière : les deux mots s'écartent l'un de l'autre. `prise` garde la frontière de départ : vers la
      // gauche, seule la fin du mot d'avant recule ; vers la droite, seul le début de ce mot avance.
      const prec = mots[i - 1];
      const frontiere = glisse.prise;
      prec.fin_ms = borner(Math.min(t, frontiere), prec.debut_ms + MIN, frontiere);
      cur.debut_ms = borner(Math.max(t, frontiere), frontiere, cur.fin_ms - MIN);
      delete prec.devine;
    } else if (glisse.mode === "motGauche") cur.debut_ms = borner(t, avant, cur.fin_ms - MIN);
    else if (glisse.mode === "motDroite") cur.fin_ms = borner(t, cur.debut_ms + MIN, apres);
    else {
      const duree = cur.fin_ms - cur.debut_ms;
      cur.debut_ms = Math.round(borner(t - glisse.prise, avant, apres - duree));
      cur.fin_ms = cur.debut_ms + duree;
    }
    delete cur.devine;
    onmots?.(m.r.id, mots);
  }

  const tempsA = (clientX: number) => borner((clientX - canvas.getBoundingClientRect().left) / pxParMs, 0, dureeMs);

  /** Dans la ligne Effets : le couloir sous la souris, et le bord, le corps ou la place vide visés */
  function toucherEffet(t: number, y: number, tolerance: number): { mode: Mode; id: number | null; effet: number; type: TypeEffet } {
    const k = borner(Math.floor((y - Y_EFFETS - 4) / COULOIR_EFFET), 0, TYPES_EFFET.length - 1);
    const type = TYPES_EFFET[k];
    const r = motsChoisie?.r;
    if (!r) return { mode: "rien", id: null, effet: -1, type };
    let meilleur: { mode: Mode; effet: number; distance: number } | null = null;
    (r.effets ?? []).forEach((e, i) => {
      if (e.type !== type) return;
      for (const [mode, bord] of [["effetGauche", e.debut_ms], ["effetDroite", e.fin_ms]] as const) {
        const d = Math.abs(t - bord);
        if (d <= tolerance && (!meilleur || d < meilleur.distance)) meilleur = { mode, effet: i, distance: d };
      }
    });
    const trouve = meilleur as { mode: Mode; effet: number } | null;
    if (trouve) return { mode: trouve.mode, id: r.id, effet: trouve.effet, type };
    const i = (r.effets ?? []).findIndex((e) => e.type === type && t > e.debut_ms && t < e.fin_ms);
    if (i >= 0) return { mode: "effetDeplacer", id: r.id, effet: i, type };
    if (t >= r.debut_ms && t <= r.fin_ms) return { mode: "effetCreer", id: r.id, effet: -1, type };
    return { mode: "rien", id: null, effet: -1, type };
  }

  /** Un temps posé dans la ligne Effets est attiré par le bord d'un mot (ou de la réplique) proche ; Alt : pas d'aimant */
  function aimanter(t: number, libre: boolean): number {
    const r = motsChoisie?.r;
    if (!r || libre) return Math.round(t);
    const bords = [r.debut_ms, r.fin_ms, ...(motsChoisie?.valides ? r.mots!.flatMap((m) => [m.debut_ms, m.fin_ms]) : [])];
    let proche = t;
    let distance = AIMANT_PX / pxParMs;
    for (const b of bords) {
      if (Math.abs(b - t) <= distance) {
        distance = Math.abs(b - t);
        proche = b;
      }
    }
    return Math.round(proche);
  }

  /** Nouveaux temps de l'effet pendant un glisser : dans la réplique, sans chevaucher un autre effet du même couloir */
  function glisserEffet(t: number, libre: boolean) {
    const r = motsChoisie?.r;
    if (!r) return;
    const g = glisseEffet;
    const effets = (r.effets ?? []).map((e) => ({ ...e }));
    const autres = effets.filter((e, i) => e.type === g.type && i !== g.index);
    // la place libre autour de l'effet (ou du point de départ, pour un nouvel effet)
    const centre = g.index >= 0 ? (g.debut + g.fin) / 2 : glisse.depart;
    const avant = Math.max(r.debut_ms, ...autres.filter((e) => e.fin_ms <= centre).map((e) => e.fin_ms));
    const apres = Math.min(r.fin_ms, ...autres.filter((e) => e.debut_ms >= centre).map((e) => e.debut_ms));
    const MIN = DUREE_MIN_EFFET_MS;
    let debut = g.debut;
    let fin = g.fin;
    if (glisse.mode === "effetCreer") {
      const a = borner(aimanter(glisse.depart, libre), avant, apres);
      const b = borner(aimanter(t, libre), avant, apres);
      debut = Math.min(a, b);
      fin = Math.max(a, b);
      if (fin - debut < MIN) return;
    } else if (glisse.mode === "effetGauche") debut = borner(aimanter(t, libre), avant, g.fin - MIN);
    else if (glisse.mode === "effetDroite") fin = borner(aimanter(t, libre), g.debut + MIN, apres);
    else {
      const duree = g.fin - g.debut;
      debut = borner(aimanter(t - glisse.prise, libre), avant, apres - duree);
      // le bout aussi est attiré par un mot
      const finAimantee = aimanter(debut + duree, libre);
      if (finAimantee !== debut + duree && finAimantee - duree >= avant && finAimantee <= apres) debut = finAimantee - duree;
      fin = debut + duree;
    }
    if (g.index < 0) {
      effets.push({ type: g.type, debut_ms: debut, fin_ms: fin });
      g.index = effets.length - 1;
      onchoisirEffet?.(g.index);
    } else effets[g.index] = { ...effets[g.index], debut_ms: debut, fin_ms: fin };
    oneffets?.(r.id, effets);
  }

  function toucher(clientX: number, clientY: number): { mode: Mode; id: number | null; mot?: number } {
    const y = clientY - canvas.getBoundingClientRect().top;
    // la règle sert à déplacer la tête de lecture
    if (y < REGLE) return { mode: "tete", id: null };
    const t = tempsA(clientX);
    const tolerance = POIGNEE_PX / pxParMs;
    if (y >= Y_EFFETS) {
      const c = toucherEffet(t, y, tolerance);
      return { mode: c.mode, id: c.id, mot: c.effet };
    }
    if (y >= HAUTEUR_ONDE) {
      const c = toucherMot(t, tolerance);
      return { mode: c.mode, id: c.id, mot: c.mot };
    }
    let bord: { id: number; mode: Mode; distance: number } | null = null;
    for (const r of repliques) {
      const g = Math.abs(t - r.debut_ms);
      const dr = Math.abs(t - r.fin_ms);
      if (g <= tolerance && (!bord || g < bord.distance)) bord = { id: r.id, mode: "gauche", distance: g };
      if (dr <= tolerance && (!bord || dr < bord.distance)) bord = { id: r.id, mode: "droite", distance: dr };
    }
    if (bord) return { mode: bord.mode, id: bord.id };
    if (Math.abs(t - position) <= tolerance) return { mode: "tete", id: null };
    let corps: { id: number; w: number } | null = null;
    for (const r of repliques) {
      if (t > r.debut_ms && t < r.fin_ms && (!corps || r.fin_ms - r.debut_ms < corps.w)) corps = { id: r.id, w: r.fin_ms - r.debut_ms };
    }
    return corps ? { mode: "deplacer", id: corps.id } : { mode: "creer", id: null };
  }

  function appui(e: PointerEvent) {
    // le clic droit ouvre le menu (contextmenu), il ne crée ni ne déplace rien
    if (e.button !== 0) return;
    // pas de sélection de texte ni de glisser natif ; un champ en cours de saisie perd le focus
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // pointeur déjà relâché : le glisser continue sans capture
    }
    const cible = toucher(e.clientX, e.clientY);
    const t = tempsA(e.clientX);
    survolee = null;
    if (cible.mode === "tete") {
      glisse = { mode: "tete", id: null, mot: -1, prise: 0, depart: t, x0: e.clientX, bouge: false };
      onseek(t, true);
      return;
    }
    if (cible.mode === "rien") return;
    if (MODES_EFFETS.includes(cible.mode)) {
      const sous = toucherEffet(t, e.clientY - canvas.getBoundingClientRect().top, POIGNEE_PX / pxParMs);
      const eff = sous.effet >= 0 ? motsChoisie?.r.effets?.[sous.effet] : undefined;
      glisseEffet = { index: eff ? sous.effet : -1, type: sous.type, debut: eff?.debut_ms ?? t, fin: eff?.fin_ms ?? t };
      glisse = { mode: cible.mode, id: cible.id, mot: -1, prise: eff ? t - eff.debut_ms : 0, depart: t, x0: e.clientX, bouge: false };
      return;
    }
    if (MODES_MOTS.includes(cible.mode)) {
      const mot = motsChoisie?.r.mots?.[cible.mot ?? -1];
      // Alt sur une frontière : séparer les deux mots au lieu de déplacer la frontière
      const separer = cible.mode === "frontiere" && e.altKey;
      glisse = {
        mode: separer ? "separer" : cible.mode,
        id: cible.id,
        mot: cible.mot ?? -1,
        prise: separer ? (mot?.debut_ms ?? t) : mot ? t - mot.debut_ms : 0,
        depart: t,
        x0: e.clientX,
        bouge: false,
      };
      return;
    }
    const r = cible.id !== null ? repliques.find((x) => x.id === cible.id) : undefined;
    glisse = { mode: cible.mode, id: cible.id, mot: -1, prise: r ? t - r.debut_ms : 0, depart: t, x0: e.clientX, bouge: false };
    if (cible.mode === "creer") provisoire = { debut: t, fin: t };
  }

  function deplacement(e: PointerEvent) {
    if (glisse.mode === "rien") {
      const c = toucher(e.clientX, e.clientY);
      canvas.style.cursor =
        c.mode === "gauche" || c.mode === "droite" || c.mode === "tete" || c.mode === "frontiere" || c.mode === "motGauche" || c.mode === "motDroite"
          ? "ew-resize"
          : c.mode === "effetGauche" || c.mode === "effetDroite"
            ? "ew-resize"
            : c.mode === "deplacer" || c.mode === "mot" || c.mode === "effetDeplacer"
              ? "grab"
              : c.mode === "effetCreer"
                ? "crosshair"
                : "default";
      const cadre = enveloppe!.getBoundingClientRect();
      survolee = survol && c.id !== null && !MODES_MOTS.includes(c.mode) && !MODES_EFFETS.includes(c.mode) ? { id: c.id, x: e.clientX - cadre.left, y: e.clientY - cadre.top } : null;
      return;
    }
    survolee = null;
    if (glisse.mode === "tete") {
      onseek(tempsA(e.clientX), true);
      return;
    }
    if (Math.abs(e.clientX - glisse.x0) > SEUIL_PX) glisse.bouge = true;
    if (!glisse.bouge) return;
    const t = tempsA(e.clientX);
    if (glisse.mode === "creer") {
      provisoire = { debut: glisse.depart, fin: t };
      return;
    }
    if (MODES_MOTS.includes(glisse.mode)) {
      glisserMot(t);
      return;
    }
    if (MODES_EFFETS.includes(glisse.mode)) {
      glisserEffet(t, e.altKey);
      return;
    }
    const r = repliques.find((x) => x.id === glisse.id);
    if (!r) return;
    if (glisse.mode === "gauche") onchange(r.id, Math.round(borner(t, 0, r.fin_ms - MIN_MS)), r.fin_ms);
    else if (glisse.mode === "droite") onchange(r.id, r.debut_ms, Math.round(borner(t, r.debut_ms + MIN_MS, dureeMs)));
    else {
      const largeurR = r.fin_ms - r.debut_ms;
      const debut = Math.round(borner(t - glisse.prise, 0, dureeMs - largeurR));
      onchange(r.id, debut, debut + largeurR);
    }
  }

  function relache(e: PointerEvent) {
    if (e.button !== 0) return;
    const g = glisse;
    glisse = { ...glisse, mode: "rien", id: null };
    if (g.mode === "tete") {
      onseek(tempsA(e.clientX), false);
    } else if (MODES_EFFETS.includes(g.mode)) {
      if (g.bouge) onfin();
      else if (g.mode === "effetCreer") {
        // clic dans une place vide : aucun effet choisi, la tête de lecture y va
        onchoisirEffet?.(null);
        onseek(tempsA(e.clientX));
      } else onchoisirEffet?.(glisseEffet.index);
    } else if (MODES_MOTS.includes(g.mode)) {
      if (g.bouge) onfin();
      else {
        const mot = motsChoisie?.r.mots?.[g.mot];
        if (mot) onjouer?.(mot.debut_ms, mot.fin_ms);
      }
    } else if (g.mode === "creer") {
      const prov = provisoire;
      provisoire = null;
      if (g.bouge && prov) {
        const a = Math.min(prov.debut, prov.fin);
        const b = Math.max(prov.debut, prov.fin);
        if (b - a >= MIN_MS) oncreate(Math.round(a), Math.round(b));
      } else {
        onselect(null);
        onseek(tempsA(e.clientX));
      }
    } else if (g.id !== null) {
      onselect(g.id, !g.bouge && (e.ctrlKey || e.metaKey || e.shiftKey));
      if (g.bouge) onfin();
    }
  }

  function menuContextuel(e: MouseEvent) {
    e.preventDefault();
    if (!onmenu) return;
    survolee = null;
    const c = toucher(e.clientX, e.clientY);
    const id = c.mode === "deplacer" || c.mode === "gauche" || c.mode === "droite" ? c.id : null;
    onmenu(id, tempsA(e.clientX), e.clientX, e.clientY);
  }

  function molette(e: WheelEvent) {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    zoomer(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - defilement.getBoundingClientRect().left);
  }
</script>

<div class="enveloppe" bind:this={enveloppe}>
  <div class="defilement" bind:this={defilement} onwheel={molette}>
    <canvas
      bind:this={canvas}
      style:height="{HAUTEUR}px"
      draggable="false"
      onpointerdown={appui}
      onpointermove={deplacement}
      onpointerup={relache}
      onpointerleave={() => (survolee = null)}
      oncontextmenu={menuContextuel}
    ></canvas>
  </div>
  {#if survolee && repliqueSurvolee}
    {@const r = repliqueSurvolee}
    <div
      class="bulle"
      style:left="{Math.min(survolee.x + 14, (enveloppe?.clientWidth ?? 800) - 330)}px"
      style:top="{survolee.y + 16}px"
    >
      <div class="entete">
        <span class="puce" style:--c={couleur(r.personnage)}></span>
        <strong>{personnages.find((x) => x.id === r.personnage)?.nom ?? "Sans personnage"}</strong>
        <span class="discret">#{r.id}</span>
      </div>
      <div class="texte">{r.texte || "(pas encore de texte)"}</div>
      <div class="discret temps">
        {(r.debut_ms / 1000).toFixed(2)} → {(r.fin_ms / 1000).toFixed(2)} s · {((r.fin_ms - r.debut_ms) / 1000).toFixed(2)} s
      </div>
    </div>
  {/if}
</div>

<style>
  .enveloppe {
    position: relative;
    user-select: none;
    -webkit-user-select: none;
  }
  .bulle {
    position: absolute;
    z-index: 5;
    pointer-events: none;
    width: 320px;
    background: var(--panneau-2);
    border: 1px solid var(--bordure-forte);
    border-radius: var(--rayon-petit);
    box-shadow: var(--ombre);
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 13px;
  }
  .bulle .entete {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .bulle .puce {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--c);
  }
  .bulle .texte {
    font-size: 14px;
  }
  .bulle .temps {
    font-size: 11.5px;
    font-family: var(--police-mono);
  }
  .defilement {
    width: 100%;
    overflow-x: auto;
    overflow-y: hidden;
    border: 1px solid var(--bordure);
    border-radius: var(--rayon-petit);
    background: #0e0d0c;
  }
  canvas {
    display: block;
    touch-action: none;
    -webkit-user-drag: none;
  }
</style>
