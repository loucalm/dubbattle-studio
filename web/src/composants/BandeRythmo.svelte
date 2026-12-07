<script lang="ts">
  // Aperçu de la bande rythmo du jeu (fiche 6.2), d'après maquettes/rythmo/rythmo.html : le texte défile de
  // droite à gauche et chaque mot passe sous la barre rouge au moment de le dire. Le personnage suivi est en
  // grand ; les autres défilent en petit et en gris au-dessus.
  import { onMount } from "svelte";
  import { decouperTexte, motsValides } from "../../../commun/mots.ts";
  import type { Personnage, Replique } from "../../../commun/types.ts";

  let {
    repliques,
    personnages,
    position,
    personnage,
    vitesse = 280,
  }: {
    repliques: Replique[];
    personnages: Personnage[];
    position: number;
    /** personnage suivi (celui de la réplique choisie) ; null : tous en grand */
    personnage: string | null;
    /** pixels par seconde */
    vitesse?: number;
  } = $props();

  const HAUTEUR = 112;
  const BARRE = 0.24;
  const TAILLE = 30;
  const Y_AUTRES = 26;
  const Y_MOI = 84;

  let canvas: HTMLCanvasElement;
  let largeur = $state(600);

  /** Les unités à dessiner : un mot calé, ou tout le texte d'une réplique sans mots. */
  const unites = $derived(
    repliques.map((r) => {
      const valides = motsValides(r);
      const textes = decouperTexte(r.texte);
      return {
        r,
        valides,
        morceaux: valides
          ? r.mots!.map((m, i) => ({ t: textes[i], d: m.debut_ms, f: m.fin_ms }))
          : [{ t: r.texte.trim() || "…", d: r.debut_ms, f: r.fin_ms }],
      };
    }),
  );

  /** Écrit un texte serré ou étiré entre x0 et x1 ; au-delà d'un certain étirement, un trait prolonge la fin. */
  function ecrire(ctx: CanvasRenderingContext2D, texte: string, x0: number, x1: number, y: number, taille: number, couleur: string, lueur: boolean) {
    const place = x1 - x0;
    if (place < 2) return;
    ctx.font = `italic ${taille}px Georgia, "DM Serif Display", serif`;
    const naturelle = Math.max(1, ctx.measureText(texte).width);
    const MAX = 1.9;
    const e = place / naturelle;
    ctx.save();
    ctx.fillStyle = couleur;
    if (lueur) {
      ctx.shadowColor = "rgba(214,174,104,.7)";
      ctx.shadowBlur = 12;
    }
    ctx.translate(x0, y);
    ctx.scale(Math.max(0.42, Math.min(MAX, e)), 1);
    ctx.fillText(texte, 0, 0);
    ctx.restore();
    if (e > MAX) {
      const debut = x0 + naturelle * MAX + 3;
      const yT = y - taille * 0.22;
      ctx.save();
      ctx.strokeStyle = couleur;
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(debut, yT);
      for (let x = debut; x < x1 - 2; x += 6) ctx.lineTo(x, yT + Math.sin((x - debut) / 6) * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  function dessiner() {
    const ctx = canvas?.getContext("2d");
    if (!ctx) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = largeur * ratio;
    canvas.height = HAUTEUR * ratio;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const pps = vitesse / 1000;
    const xB = largeur * BARRE;
    const x = (ms: number) => xB + (ms - position) * pps;

    ctx.fillStyle = "#1d1513";
    ctx.fillRect(0, 0, largeur, HAUTEUR);
    ctx.fillStyle = "rgba(0,0,0,.2)";
    ctx.fillRect(0, 0, largeur, 38);
    ctx.textBaseline = "alphabetic";

    for (const u of unites) {
      const r = u.r;
      if (x(r.fin_ms) < -40 || x(r.debut_ms) > largeur + 40) continue;
      const moi = personnage === null || r.personnage === personnage;
      if (moi) {
        const xd = x(r.debut_ms);
        ctx.fillStyle = "rgba(214,174,104,.06)";
        ctx.fillRect(xd, 42, x(r.fin_ms) - xd, HAUTEUR - 46);
        ctx.fillStyle = "#d6ae68";
        ctx.fillRect(xd - 1, 42, 2, HAUTEUR - 46);
        ctx.font = "700 10px Segoe UI, system-ui, sans-serif";
        const nom = personnages.find((p) => p.id === r.personnage)?.nom ?? "?";
        ctx.fillText(`${nom.toUpperCase()} · ${r.id}${u.valides ? "" : " · mots non calés"}`, xd + 5, 52);
      }
      for (const m of u.morceaux) {
        const x0 = x(m.d);
        const x1 = x(m.f);
        if (x1 < 0 || x0 > largeur) continue;
        if (!moi) {
          ecrire(ctx, m.t, x0, Math.max(x1 - 3, x0 + 4), Y_AUTRES, 15, "rgba(243,237,226,.3)", false);
          continue;
        }
        const actif = m.d <= position && position < m.f;
        const dit = m.f <= position;
        const couleur = !u.valides ? "rgba(243,237,226,.35)" : actif ? "#d6ae68" : dit ? "rgba(214,174,104,.55)" : "#f3ede2";
        ecrire(ctx, m.t, x0 + 1, x1 - 4, Y_MOI, TAILLE, couleur, actif && u.valides);
      }
    }

    // barre de synchro
    ctx.fillStyle = "#a8252e";
    ctx.fillRect(xB - 1.5, 0, 3, HAUTEUR);
    ctx.beginPath();
    ctx.moveTo(xB - 7, 0);
    ctx.lineTo(xB + 7, 0);
    ctx.lineTo(xB, 8);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(xB - 7, HAUTEUR);
    ctx.lineTo(xB + 7, HAUTEUR);
    ctx.lineTo(xB, HAUTEUR - 8);
    ctx.fill();
  }

  $effect(() => {
    void [unites, position, personnage, largeur, vitesse, personnages];
    dessiner();
  });

  onMount(() => {
    const ro = new ResizeObserver(() => (largeur = canvas.clientWidth));
    ro.observe(canvas);
    return () => ro.disconnect();
  });
</script>

<canvas bind:this={canvas} style:height="{HAUTEUR}px" aria-label="Aperçu de la bande rythmo"></canvas>

<style>
  canvas {
    display: block;
    width: 100%;
    border-radius: var(--rayon-petit);
    border: 1px solid var(--bordure);
  }
</style>
