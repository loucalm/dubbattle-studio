<script lang="ts">
  // Étape 4 : les répliques (bornes avec marges de souffle, personnage, texte).
  // Propositions automatiques : détection de parole (VAD de la V2) et transcription Whisper.
  // Les modifications sont enregistrées toutes seules, peu après la dernière.
  import { onDestroy } from "svelte";
  import BandeRythmo from "../composants/BandeRythmo.svelte";
  import BarreTache from "../composants/BarreTache.svelte";
  import ChampTemps from "../composants/ChampTemps.svelte";
  import EditeurRepliques from "../composants/EditeurRepliques.svelte";
  import EnteteEtape from "../composants/EnteteEtape.svelte";
  import { api } from "../lib/api.ts";
  import { ADRESSE_VOIX_TEST, effetSurVoixTest } from "../lib/effets.ts";
  import { chargerTampon, contexteAudio, Lecteur } from "../lib/lecteur.ts";
  import { couleurDe, dansUnChamp } from "../lib/outils.ts";
  import type { ProjetOuvert } from "../lib/projet.svelte.ts";
  import { studio } from "../lib/studio.svelte.ts";
  import { identifiantLibre, versIdentifiant } from "../../../commun/identifiants.ts";
  import { ipsCible } from "../../../commun/encodage.ts";
  import { dureeExtrait } from "../../../commun/publication.ts";
  import {
    couperReplique,
    fusionnerPlusieurs,
    fusionnerRepliques,
    MARGE_COUPE_MS,
    problemesRepliques,
    sontConsecutives,
    trierRepliques,
  } from "../../../commun/repliques.ts";
  import { calerMots, decouperTexte, motsApresBornes, motsValides } from "../../../commun/mots.ts";
  import { effetsApresBornes, effetsNormalises, INTENSITE_DEFAUT, intensiteDe, LIBELLES_EFFET, TYPES_EFFET } from "../../../commun/effets.ts";
  import { formaterTemps } from "../../../commun/temps.ts";
  import { detecterParole } from "../../../commun/vad.ts";
  import type { EffetReplique, Personnage, Replique, Transcription, TypeEffet } from "../../../commun/types.ts";

  let { ouvert }: { ouvert: ProjetOuvert } = $props();

  const d = $derived(ouvert.detail!);
  const p = $derived(d.projet);
  const duree = $derived(dureeExtrait(p));

  // ---- copie locale, enregistrée automatiquement ----
  // svelte-ignore state_referenced_locally
  let repliques = $state<Replique[]>($state.snapshot(p.repliques));
  // svelte-ignore state_referenced_locally
  let personnages = $state<Personnage[]>($state.snapshot(p.personnages));
  // svelte-ignore state_referenced_locally
  let prochainId = $state(p.prochain_id_replique);
  let sale = $state(false);
  let enregistrement = $state(false);
  let minuterie: ReturnType<typeof setTimeout> | null = null;
  // svelte-ignore state_referenced_locally
  let versionServeur = p.modifie_le;

  $effect(() => {
    // le serveur a changé (autre onglet, tâche, découpe…) : on reprend sa version si rien n'est en attente
    if (p.modifie_le !== versionServeur && !sale && !enregistrement) {
      versionServeur = p.modifie_le;
      repliques = $state.snapshot(p.repliques);
      personnages = $state.snapshot(p.personnages);
      prochainId = p.prochain_id_replique;
    }
  });

  function changer(immediat = false) {
    sale = true;
    if (minuterie) clearTimeout(minuterie);
    minuterie = setTimeout(() => void enregistrer(), immediat ? 0 : 700);
  }

  async function enregistrer() {
    // un enregistrement à la fois : celui en cours relance le suivant (sinon une réponse plus ancienne
    // pourrait revenir après et remplacer les dernières modifications)
    if (!sale || enregistrement) return;
    enregistrement = true;
    sale = false;
    const ok = await ouvert.modifier({
      personnages: $state.snapshot(personnages),
      repliques: $state.snapshot(repliques),
      prochain_id_replique: prochainId,
    });
    versionServeur = ouvert.projet?.modifie_le ?? versionServeur;
    enregistrement = false;
    if (!ok) sale = true;
    else if (sale) void enregistrer();
  }

  // Avant d'annuler ou de rétablir, ce qui attend encore d'être enregistré l'est tout de suite
  // svelte-ignore state_referenced_locally
  const lacher = ouvert.retenir(async () => {
    if (minuterie) clearTimeout(minuterie);
    await enregistrer();
  });

  onDestroy(() => {
    arreterTest();
    lacher();
    if (minuterie) clearTimeout(minuterie);
    if (sale) void enregistrer();
    lecteur.detruire();
  });

  // ---- lecture ----
  const lecteur = new Lecteur();
  let tamponVoice = $state<AudioBuffer | null>(null);
  let elementVideo = $state<HTMLVideoElement | null>(null);
  let position = $state(0);
  let enLecture = $state(false);
  let entendre = $state<"voice" | "original">("voice");
  let erreurAudio = $state<string | null>(null);
  lecteur.surPosition = (ms) => {
    position = ms;
    enLecture = lecteur.enLecture;
  };
  lecteur.surFin = () => {
    enLecture = false;
    arreterTest();
  };

  $effect(() => {
    lecteur.attacherVideo(elementVideo, d.lecture.video?.decalage_ms ?? 0);
  });

  $effect(() => {
    const url = d.lecture.voice;
    if (!url) return;
    void chargerTampon(url)
      .then((t) => {
        tamponVoice = t;
        lecteur.ajouterPiste("voice", t, entendre === "voice" ? 1 : 0);
        erreurAudio = null;
      })
      .catch((e: Error) => (erreurAudio = e.message));
  });

  $effect(() => {
    const url = d.lecture.mix;
    if (!url) return;
    void chargerTampon(url).then((t) => lecteur.ajouterPiste("original", t, entendre === "original" ? 1 : 0));
  });

  // ---- préférences de l'éditeur, gardées dans le navigateur ----
  function preference(cle: string, defaut: boolean): boolean {
    try {
      const v = localStorage.getItem(`studio.repliques.${cle}`);
      return v === null ? defaut : v === "1";
    } catch {
      return defaut;
    }
  }
  function memoriser(cle: string, valeur: boolean) {
    try {
      localStorage.setItem(`studio.repliques.${cle}`, valeur ? "1" : "0");
    } catch {
      // stockage indisponible : la préférence ne dure que la session
    }
  }
  let apercuSurvol = $state(preference("survol", true));
  let sonImage = $state(preference("son-image", true));

  // ---- image par image ----
  const dureeImageMs = $derived(1000 / ipsCible(p.source.video.ips));
  function pas(images: number) {
    lecteur.pause();
    arreterTest();
    enLecture = false;
    const cible = Math.max(0, Math.min(duree, (Math.round(position / dureeImageMs) + images) * dureeImageMs));
    lecteur.aller(cible);
    position = cible;
    if (sonImage) lecteur.apercu(cible, Math.max(dureeImageMs, 60) * (Math.abs(images) > 1 ? 4 : 1));
  }

  /** Tête de lecture attrapée à la souris : lecture en pause, et un bref son si l'option est active. */
  let dernierSon = 0;
  function deplacerTete(ms: number, glisse = false) {
    if (glisse && lecteur.enLecture) {
      lecteur.pause();
      arreterTest();
      enLecture = false;
    }
    lecteur.aller(ms);
    position = ms;
    if (glisse && sonImage && performance.now() - dernierSon > 70) {
      dernierSon = performance.now();
      lecteur.apercu(ms, 70);
    }
  }

  function basculerEcoute(quoi: "voice" | "original") {
    entendre = quoi;
    lecteur.solo(quoi);
  }

  function lireReplique(r: Replique) {
    arreterTest();
    lecteur.jouer(r.debut_ms, r.fin_ms);
    enLecture = true;
  }

  /** Lecture ou pause (le test d'un effet s'arrête). */
  function basculerLecture() {
    arreterTest();
    lecteur.basculer();
    enLecture = lecteur.enLecture;
  }

  // ---- tester un effet sur la voix de test (le même rendu que le jeu, lib/effets.ts) ----
  // Pas sur la voice d'origine : elle a souvent déjà l'effet qu'on veut reproduire.
  let sourceTest: AudioBufferSourceNode | null = null;
  /** rang de l'effet en cours de test, ou en cours de calcul */
  let effetTeste = $state<number | null>(null);
  function arreterTest() {
    sourceTest?.stop();
    sourceTest = null;
    effetTeste = null;
  }
  async function testerEffet(r: Replique, i: number) {
    const effet = r.effets?.[i];
    if (!effet) return;
    const meme = effetTeste === i && sourceTest;
    arreterTest();
    if (meme) return; // second clic : on arrête
    lecteur.pause();
    enLecture = false;
    effetTeste = i;
    try {
      const voix = await chargerTampon(ADRESSE_VOIX_TEST).catch(() => {
        throw new Error(`voix de test introuvable : dépose un fichier « voix-test.mp3 » dans studio/web/public, puis npm run build`);
      });
      const rendu = await effetSurVoixTest(voix, effet);
      if (effetTeste !== i) return; // un autre test a commencé entre-temps
      const ctx = contexteAudio();
      void ctx.resume();
      const source = ctx.createBufferSource();
      source.buffer = rendu;
      source.connect(ctx.destination);
      source.onended = () => {
        if (sourceTest === source) arreterTest();
      };
      source.start();
      sourceTest = source;
      erreurAudio = null;
    } catch (e) {
      effetTeste = null;
      erreurAudio = `Test de l'effet impossible : ${(e as Error).message}`;
    }
  }

  // ---- sélection et édition ----
  let transcription = $state<Transcription | null>(null);
  let detection = $state<string | null>(null);
  let selection = $state<number | null>(null);
  let editeur = $state<EditeurRepliques | null>(null);
  const choisie = $derived(repliques.find((r) => r.id === selection) ?? null);
  const triees = $derived(trierRepliques(repliques));
  const problemes = $derived(problemesRepliques(repliques, duree, personnages));
  const problemesDe = (id: number) => problemes.filter((x) => x.replique === id);

  // sélection multiple (Ctrl ou Maj + clic) ; `selection` reste la réplique affichée dans le panneau
  let selectionnees = $state<number[]>([]);
  /** Répliques visées par les actions : la sélection multiple, sinon la réplique choisie. */
  const cibles = $derived(
    selectionnees.length ? selectionnees.filter((id) => repliques.some((r) => r.id === id)) : selection !== null ? [selection] : [],
  );

  function selectionner(id: number | null, montrer = false, ajouter = false) {
    if (ajouter && id !== null) {
      const deja = cibles.includes(id);
      selectionnees = deja ? cibles.filter((x) => x !== id) : [...cibles, id];
      selection = deja ? (selectionnees.at(-1) ?? null) : id;
    } else {
      selectionnees = id === null ? [] : [id];
      selection = id;
    }
    if (selection !== null && montrer) editeur?.montrer(selection);
  }

  // ---- Effets sur la voix (fiche 6.2 et 7.4) ----
  // Posés et glissés sur la ligne Effets de la timeline ; type et intensité de l'effet choisi dans le panneau.
  /** Rang de l'effet choisi dans les effets de la réplique choisie */
  let effetChoisi = $state<number | null>(null);
  /** Type d'une plage posée en glissant dans la piste Effets : le dernier choisi, gardé dans le navigateur */
  let typeNouvelEffet = $state<TypeEffet>(typeMemorise());
  function typeMemorise(): TypeEffet {
    try {
      const t = localStorage.getItem("studio.repliques.type-effet") as TypeEffet | null;
      return t && TYPES_EFFET.includes(t) ? t : "reverbe";
    } catch {
      return "reverbe";
    }
  }
  function choisirTypeNouvelEffet(t: TypeEffet) {
    typeNouvelEffet = t;
    try {
      localStorage.setItem("studio.repliques.type-effet", t);
    } catch {
      // stockage indisponible : le choix ne dure que la session
    }
  }
  $effect(() => {
    void selection;
    effetChoisi = null;
  });

  /** Le rang, dans des effets rangés, de celui qui correspond le mieux à `e` (même type, plus grand recouvrement) */
  function retrouverEffet(effets: EffetReplique[], e: EffetReplique | null): number | null {
    if (!e) return null;
    let meilleur: number | null = null;
    let recouvrement = 0;
    effets.forEach((x, i) => {
      const commun = Math.min(x.fin_ms, e.fin_ms) - Math.max(x.debut_ms, e.debut_ms);
      if (x.type === e.type && commun > recouvrement) {
        recouvrement = commun;
        meilleur = i;
      }
    });
    return meilleur;
  }

  /** Remplace les effets de la réplique, rangés dans ses bornes ; l'effet choisi le reste */
  function changerEffets(id: number, effets: EffetReplique[], choisi: EffetReplique | null = null) {
    const r = repliques.find((x) => x.id === id);
    if (!r) return;
    const ranges = effetsNormalises(effets, r);
    if (ranges.length) r.effets = ranges;
    else delete r.effets;
    effetChoisi = retrouverEffet(ranges, choisi);
    changer(true);
  }

  function modifierEffet(r: Replique, i: number, changements: Partial<EffetReplique>) {
    const effets = (r.effets ?? []).map((e, j) => (j === i ? { ...e, ...changements } : e));
    changerEffets(r.id, effets, effets[i]);
  }

  function supprimerEffet(r: Replique, i: number) {
    changerEffets(
      r.id,
      (r.effets ?? []).filter((_, j) => j !== i),
    );
  }

  /** Fin d'un glisser sur la timeline : les effets de la réplique choisie sont rangés, puis tout est enregistré */
  function finGlisser() {
    const r = choisie;
    if (r?.effets) {
      const avant = effetChoisi !== null ? r.effets[effetChoisi] : null;
      const ranges = effetsNormalises(r.effets, r);
      if (ranges.length) r.effets = ranges;
      else delete r.effets;
      effetChoisi = retrouverEffet(ranges, avant);
    }
    changer(true);
  }

  /** « du mot … au mot … » ou les temps, pour décrire une plage */
  function plageEnMots(r: Replique, e: EffetReplique): string {
    if (!motsValides(r)) return `${formaterTemps(e.debut_ms)} → ${formaterTemps(e.fin_ms)}`;
    const textes = decouperTexte(r.texte);
    const dedans = r.mots!.map((m, i) => ({ m, i })).filter(({ m }) => m.fin_ms > e.debut_ms + 5 && m.debut_ms < e.fin_ms - 5);
    if (!dedans.length) return "entre deux mots";
    const premier = textes[dedans[0].i];
    const dernier = textes[dedans.at(-1)!.i];
    return dedans.length === 1 ? `« ${premier} »` : `« ${premier} » → « ${dernier} »`;
  }

  function modifierReplique(id: number, changements: Partial<Replique>, immediat = false) {
    const r = repliques.find((x) => x.id === id);
    if (!r) return;
    const avant = { debut_ms: r.debut_ms, fin_ms: r.fin_ms };
    Object.assign(r, changements);
    if (r.mots) {
      // les mots suivent : bornes déplacées ou étirées, texte dont le nombre de mots change (recalé)
      if (r.debut_ms !== avant.debut_ms || r.fin_ms !== avant.fin_ms) r.mots = motsApresBornes(r.mots, avant, r);
      if (changements.texte !== undefined && decouperTexte(r.texte).length !== r.mots.length) calerReplique(r);
    }
    // les effets aussi : ils suivent la réplique déplacée, et restent dans ses bornes
    if (r.effets && (r.debut_ms !== avant.debut_ms || r.fin_ms !== avant.fin_ms)) {
      r.effets = effetsApresBornes(r.effets, avant, r);
      if (!r.effets.length) delete r.effets;
    }
    changer(immediat);
  }

  // ---- temps des mots (bande rythmo, fiche 6.2 et 7.4) ----
  const motsTranscrits = $derived(transcription?.segments.flatMap((s) => s.mots) ?? []);
  /** Cale (ou recale) les mots d'une réplique sur la transcription ; sans transcription, au prorata des lettres. */
  function calerReplique(r: Replique) {
    const mots = calerMots(r.texte, r.debut_ms, r.fin_ms, motsTranscrits);
    if (mots.length) r.mots = mots;
    else delete r.mots;
  }
  function calerUne(id: number) {
    const r = repliques.find((x) => x.id === id);
    if (!r) return;
    calerReplique(r);
    changer(true);
  }
  /** Cale les mots des répliques qui n'en ont pas de valides (les corrections faites à la main sont gardées). */
  function calerToutes() {
    let n = 0;
    for (const r of repliques) {
      if (motsValides(r) || !r.texte.trim()) continue;
      calerReplique(r);
      n++;
    }
    changer(true);
    detection = n
      ? `Mots calés sur ${n} réplique(s)${transcription ? "" : " (sans transcription : au prorata des lettres)"}. Les mots devinés sont soulignés en rouge sous la forme d'onde.`
      : "Toutes les répliques ont déjà leurs mots.";
  }
  const etatMots = (r: Replique) => {
    if (!r.mots) return "pas calés";
    if (!motsValides(r)) return "à recaler";
    const devines = r.mots.filter((m) => m.devine).length;
    return `${r.mots.length} mot(s) calé(s)${devines ? `, ${devines} deviné(s)` : ""}`;
  };
  const sansMots = $derived(repliques.filter((r) => r.texte.trim() && !motsValides(r)).length);

  function nouvelleReplique(debut: number, fin: number, texte = "", personnage?: string) {
    const r: Replique = {
      id: prochainId,
      personnage: personnage ?? (personnages.length === 1 ? personnages[0].id : (choisie?.personnage ?? "")),
      debut_ms: Math.round(debut),
      fin_ms: Math.round(fin),
      texte,
    };
    prochainId += 1;
    repliques.push(r);
    changer();
    return r;
  }

  function supprimer(ids: number[]) {
    if (!ids.length) return;
    const restantes = triees.filter((r) => !ids.includes(r.id));
    const i = triees.findIndex((r) => r.id === ids[0]);
    repliques = repliques.filter((r) => !ids.includes(r.id));
    const suivante = triees.slice(i).find((r) => !ids.includes(r.id)) ?? restantes.at(-1);
    selectionner(suivante?.id ?? null);
    changer(true);
  }

  function attribuer(ids: number[], personnage: string) {
    for (const r of repliques) if (ids.includes(r.id)) r.personnage = personnage;
    changer(true);
  }

  /** Fusionne la réplique choisie avec la suivante (ou la précédente) : bornes réunies, textes mis bout à bout. */
  function fusionner(id: number, sens: "suivante" | "precedente") {
    const resultat = fusionnerRepliques(repliques, id, sens);
    if (!resultat) return;
    repliques = resultat.repliques;
    selectionner(id);
    changer(true);
  }
  const voisine = (sens: "suivante" | "precedente", id = selection) => {
    const i = triees.findIndex((r) => r.id === id);
    return i < 0 ? undefined : triees[sens === "suivante" ? i + 1 : i - 1];
  };

  /**
   * Fusionne toutes les répliques sélectionnées, même si d'autres sont entre elles (celles-ci restent et chevauchent
   * la réplique fusionnée) ; garde la réplique choisie.
   */
  const fusionPossible = $derived(cibles.length >= 2);
  const fusionAvecAutres = $derived(cibles.length >= 2 && !sontConsecutives(repliques, cibles));
  function fusionnerSelection() {
    const garder = selection !== null && cibles.includes(selection) ? selection : cibles[0];
    const avecAutres = fusionAvecAutres;
    const resultat = fusionnerPlusieurs(repliques, cibles, garder);
    if (!resultat) return;
    repliques = resultat.repliques;
    selectionner(garder);
    changer(true);
    if (avecAutres) ouvert.notifier("Fusionnées : les répliques qui étaient entre elles restent, par-dessus (Ctrl + Z pour annuler)", "ok");
  }

  /** Coupe une réplique en deux à un instant (par défaut : la tête de lecture si elle est dedans, sinon le milieu). */
  function couper(id: number, instant?: number) {
    const r = repliques.find((x) => x.id === id);
    if (!r) return;
    const t = instant ?? (position > r.debut_ms && position < r.fin_ms ? position : (r.debut_ms + r.fin_ms) / 2);
    const mots = transcription?.segments.flatMap((s) => s.mots) ?? [];
    const resultat = couperReplique(repliques, id, t, prochainId, mots);
    if (!resultat) return;
    prochainId += 1;
    repliques = resultat.repliques;
    selectionner(resultat.nouvelle.id);
    changer(true);
  }
  const coupable = (id: number | null, instant: number) => {
    const r = repliques.find((x) => x.id === id);
    return !!r && instant >= r.debut_ms + MARGE_COUPE_MS && instant <= r.fin_ms - MARGE_COUPE_MS;
  };

  // ---- menu du clic droit ----
  let menu = $state<{ x: number; y: number; id: number | null; ms: number } | null>(null);
  function ouvrirMenu(id: number | null, ms: number, x: number, y: number) {
    // clic droit sur une réplique hors de la sélection : elle devient la sélection
    if (id !== null && !cibles.includes(id)) selectionner(id);
    menu = { x: Math.min(x, window.innerWidth - 270), y: Math.min(y, window.innerHeight - 320), id, ms };
  }
  function action(faire: () => void) {
    menu = null;
    faire();
  }

  // ---- personnages ----
  let nouveauNom = $state("");
  function ajouterPersonnage() {
    const nom = nouveauNom.trim();
    if (!nom) return;
    const id = identifiantLibre(versIdentifiant(nom) || "personnage", new Set(personnages.map((x) => x.id)));
    personnages.push({ id, nom });
    nouveauNom = "";
    if (choisie && !personnages.some((x) => x.id === choisie.personnage)) choisie.personnage = id;
    changer();
  }
  function retirerPersonnage(id: string) {
    personnages = personnages.filter((x) => x.id !== id);
    for (const r of repliques) if (r.personnage === id) r.personnage = "";
    changer(true);
  }
  const nombreRepliques = (id: string) => repliques.filter((r) => r.personnage === id).length;

  // ---- propositions automatiques ----
  function detecter() {
    if (!tamponVoice) return;
    const canaux = Array.from({ length: tamponVoice.numberOfChannels }, (_, c) => tamponVoice!.getChannelData(c));
    const segments = detecterParole(canaux, tamponVoice.sampleRate);
    let ajoutees = 0;
    for (const s of segments) {
      const chevauche = repliques.some((r) => s.debut_ms < r.fin_ms && s.fin_ms > r.debut_ms);
      if (!chevauche) {
        nouvelleReplique(s.debut_ms, s.fin_ms);
        ajoutees++;
      }
    }
    detection = `${segments.length} passage(s) de parole détecté(s), ${ajoutees} réplique(s) ajoutée(s) là où il n'y en avait pas.`;
  }

  $effect(() => {
    if (p.transcription) void api.transcription(p.id).then((t) => (transcription = t)).catch(() => (transcription = null));
  });
  const tacheTranscription = $derived(studio.derniereTache(p.id, "transcription"));
  const transcriptionEnCours = $derived(tacheTranscription?.etat === "en_cours" || tacheTranscription?.etat === "attente");

  /** Texte des mots dont le milieu tombe dans la réplique. */
  function motsDe(debut: number, fin: number): string {
    if (!transcription) return "";
    return transcription.segments
      .flatMap((s) => s.mots)
      .filter((m) => (m.debut_ms + m.fin_ms) / 2 >= debut && (m.debut_ms + m.fin_ms) / 2 <= fin)
      .map((m) => m.mot)
      .join("")
      .trim();
  }

  function remplirTextes() {
    let n = 0;
    for (const r of repliques) {
      if (r.texte.trim()) continue;
      const texte = motsDe(r.debut_ms, r.fin_ms);
      if (texte) {
        r.texte = texte;
        n++;
      }
    }
    changer();
    detection = `${n} texte(s) rempli(s) depuis la transcription.`;
  }

  function creerDepuisTranscription() {
    if (!transcription) return;
    for (const s of transcription.segments) {
      nouvelleReplique(Math.max(0, s.debut_ms - 150), Math.min(duree, s.fin_ms + 150), s.texte);
    }
    detection = `${transcription.segments.length} réplique(s) créée(s) depuis la transcription : vérifie les bornes et attribue les personnages.`;
  }

  // ---- clavier ----
  function clavier(e: KeyboardEvent) {
    if (dansUnChamp(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    const i = triees.findIndex((r) => r.id === selection);
    if (e.key === " ") basculerLecture();
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const sens = e.key === "ArrowLeft" ? -1 : 1;
      pas(e.shiftKey ? sens * Math.round(1000 / dureeImageMs) : sens);
    } else if (e.key === "Enter" && choisie && e.shiftKey) {
      if (choisie.effets?.length) void testerEffet(choisie, effetChoisi ?? 0);
    }
    else if (e.key === "Enter" && choisie) lireReplique(choisie);
    else if ((e.key === "Delete" || e.key === "Backspace") && choisie && effetChoisi !== null) supprimerEffet(choisie, effetChoisi);
    else if ((e.key === "Delete" || e.key === "Backspace") && cibles.length) supprimer(cibles);
    else if (e.key === "Escape" && effetChoisi !== null) effetChoisi = null;
    else if (e.key.toLowerCase() === "f" && cibles.length >= 2) fusionnerSelection();
    else if (e.key.toLowerCase() === "f" && choisie) fusionner(choisie.id, e.shiftKey ? "precedente" : "suivante");
    else if (e.key.toLowerCase() === "c" && choisie) couper(choisie.id);
    else if (e.key.toLowerCase() === "n") selectionner(nouvelleReplique(position, Math.min(duree, position + 1500)).id);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const suivante = triees[Math.max(0, Math.min(triees.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
      if (suivante) {
        selectionner(suivante.id, true);
        lecteur.aller(suivante.debut_ms);
      }
    } else if (/^[1-9]$/.test(e.key) && cibles.length) {
      const perso = personnages[Number(e.key) - 1];
      if (perso) attribuer(cibles, perso.id);
    } else if (e.key === "Escape") {
      if (menu) menu = null;
      else selectionner(null);
    }
    else return;
    e.preventDefault();
  }
</script>

<svelte:window onkeydown={clavier} />

<EnteteEtape
  etape="repliques"
  id={p.id}
  description="Chaque réplique : une zone sur la voice, marges de souffle comprises, avec son personnage et son texte. Les id ne sont jamais réutilisés."
>
  {#snippet actions()}
    <span class="petit discret etat-enregistrement">
      {enregistrement ? "Enregistrement…" : sale ? "Modifié" : "✓ Enregistré"}
    </span>
  {/snippet}
</EnteteEtape>

{#if !p.decoupe}
  <p class="message attention">Fais d'abord la découpe (étape 2).</p>
{:else}
  {#if !d.lecture.voice}
    <p class="message attention">Pas de voice à afficher : lance une séparation (étape 3). Les répliques restent modifiables dans la liste.</p>
  {/if}
  {#if erreurAudio}<p class="message erreur">{erreurAudio}</p>{/if}

  <div class="haut">
    <div class="video">
      {#if d.lecture.video}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video bind:this={elementVideo} src={d.lecture.video.url} preload="auto" muted></video>
      {:else}
        <div class="sans-video discret petit">{d.lecture.raison_video}</div>
      {/if}
      <BandeRythmo {repliques} {personnages} {position} personnage={choisie?.personnage ?? null} />
    </div>

    <section class="panneau pile detail">
      {#if choisie}
        <div class="ligne">
          <h3>Réplique {choisie.id}</h3>
          <span class="espaceur"></span>
          <button class="petit" onclick={() => lireReplique(choisie)}>▶ Écouter <kbd>Entrée</kbd></button>
          <button class="petit danger" onclick={() => supprimer([choisie.id])}>Supprimer</button>
        </div>
        <div class="ligne">
          <label class="champ">
            Début
            <ChampTemps valeur={choisie.debut_ms} onchange={(ms) => modifierReplique(choisie.id, { debut_ms: ms }, true)} />
          </label>
          <label class="champ">
            Fin
            <ChampTemps valeur={choisie.fin_ms} onchange={(ms) => modifierReplique(choisie.id, { fin_ms: ms }, true)} />
          </label>
          <div class="champ">
            <span class="discret petit">Durée</span>
            <span class="mono">{((choisie.fin_ms - choisie.debut_ms) / 1000).toFixed(2)} s</span>
          </div>
        </div>
        <div class="personnages-choix">
          {#each personnages as perso, i (perso.id)}
            <button
              class="petit"
              class:actif={choisie.personnage === perso.id}
              style:--c={couleurDe(personnages, perso.id)}
              onclick={() => modifierReplique(choisie.id, { personnage: perso.id }, true)}
            >
              <span class="puce"></span>{perso.nom} <kbd>{i + 1}</kbd>
            </button>
          {/each}
        </div>
        <label class="champ">
          Texte
          <textarea
            rows="2"
            value={choisie.texte}
            oninput={(e) => modifierReplique(choisie.id, { texte: (e.currentTarget as HTMLTextAreaElement).value })}
          ></textarea>
        </label>
        {#if transcription && !choisie.texte.trim() && motsDe(choisie.debut_ms, choisie.fin_ms)}
          <button class="petit discret" onclick={() => modifierReplique(choisie.id, { texte: motsDe(choisie.debut_ms, choisie.fin_ms) }, true)}>
            Whisper propose : « {motsDe(choisie.debut_ms, choisie.fin_ms)} »
          </button>
        {/if}
        <div class="ligne mots">
          <span class="petit">Mots (bande rythmo) :</span>
          <span class="petit" class:attention={!motsValides(choisie)} class:discret={motsValides(choisie)}>{etatMots(choisie)}</span>
          <span class="espaceur"></span>
          <button
            class="petit"
            onclick={() => calerUne(choisie.id)}
            disabled={!choisie.texte.trim()}
            title={choisie.mots ? "Relance le calage automatique : les corrections à la main de cette réplique sont perdues" : "Cale les mots sur la transcription"}
          >
            {choisie.mots ? "Recaler la réplique" : "Caler les mots"}
          </button>
        </div>
        <div class="effets">
          <div class="ligne">
            <span class="petit">Effets sur la voix</span>
            <span class="espaceur"></span>
            <label class="petit discret" title="Type de la plage posée en glissant dans une place vide de la piste Effets, sous les mots">
              Nouvelle plage :
              <select value={typeNouvelEffet} onchange={(e) => choisirTypeNouvelEffet((e.currentTarget as HTMLSelectElement).value as TypeEffet)}>
                {#each TYPES_EFFET as t (t)}<option value={t}>{LIBELLES_EFFET[t]}</option>{/each}
              </select>
            </label>
          </div>
          <div class="ligne">
            {#if !choisie.effets?.length}
              <span class="petit discret">aucun · glisse dans la piste Effets, sous les mots, pour en poser un</span>
            {/if}
          </div>
          {#each choisie.effets ?? [] as effet, i (i)}
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
            <div class="effet" class:choisi={i === effetChoisi} style:--c="var(--effet-{effet.type})" onclick={() => (effetChoisi = i)}>
              <div class="ligne">
                <span class="puce"></span>
                <select
                  value={effet.type}
                  onchange={(e) => {
                    const type = (e.currentTarget as HTMLSelectElement).value as TypeEffet;
                    choisirTypeNouvelEffet(type);
                    modifierEffet(choisie, i, { type, intensite: undefined });
                  }}
                >
                  {#each TYPES_EFFET as t (t)}<option value={t}>{LIBELLES_EFFET[t]}</option>{/each}
                </select>
                <span class="petit discret plage">{plageEnMots(choisie, effet)}</span>
                <span class="espaceur"></span>
                <button
                  class="petit"
                  class:actif={effetTeste === i}
                  title="Écouter cet effet, à cette intensité, sur la voix de test (Maj + Entrée pour l'effet choisi)"
                  onclick={(e) => (e.stopPropagation(), void testerEffet(choisie, i))}>{effetTeste === i ? "■" : "▶"} Tester</button
                >
                <button class="petit" title="Retirer cet effet (Suppr quand il est choisi)" onclick={(e) => (e.stopPropagation(), supprimerEffet(choisie, i))}>✕</button>
              </div>
              <label class="ligne intensite">
                <span class="petit">Intensité</span>
                <input
                  type="range"
                  min="0"
                  max="100"
                  step="5"
                  value={intensiteDe(effet)}
                  oninput={(e) => {
                    // en direct sur la timeline ; rangé et enregistré au relâcher
                    effet.intensite = Number((e.currentTarget as HTMLInputElement).value);
                    sale = true;
                  }}
                  onchange={(e) => modifierEffet(choisie, i, { intensite: Number((e.currentTarget as HTMLInputElement).value) })}
                />
                <span class="mono petit valeur">{intensiteDe(effet)} %</span>
                {#if intensiteDe(effet) !== INTENSITE_DEFAUT[effet.type]}
                  <button
                    class="petit discret"
                    title="Revenir à l'intensité par défaut ({INTENSITE_DEFAUT[effet.type]} %)"
                    onclick={() => modifierEffet(choisie, i, { intensite: undefined })}>↺</button
                  >
                {/if}
              </label>
            </div>
          {/each}
        </div>
        {#if cibles.length >= 2}
          <div class="ligne">
            <span class="petit">{cibles.length} répliques sélectionnées</span>
            <button
              class="petit"
              onclick={fusionnerSelection}
              disabled={!fusionPossible}
              title={fusionAvecAutres ? "D'autres répliques sont entre elles : elles resteront, par-dessus la réplique fusionnée" : ""}
            >
              Fusionner la sélection <kbd>F</kbd>
            </button>
          </div>
        {:else}
          <div class="ligne">
            <button class="petit" onclick={() => fusionner(choisie.id, "precedente")} disabled={!voisine("precedente")}>
              Fusionner avec la précédente <kbd>Maj</kbd>+<kbd>F</kbd>
            </button>
            <button class="petit" onclick={() => fusionner(choisie.id, "suivante")} disabled={!voisine("suivante")}>
              Fusionner avec la suivante <kbd>F</kbd>
            </button>
            <button
              class="petit"
              onclick={() => couper(choisie.id)}
              title="À la tête de lecture si elle est dans la réplique, sinon au milieu"
            >
              Couper en deux <kbd>C</kbd>
            </button>
          </div>
        {/if}
        {#each problemesDe(choisie.id) as pb, i (i)}
          <p class="petit" class:erreur={pb.grave} class:attention={!pb.grave}>{pb.message}</p>
        {/each}
      {:else}
        <p class="discret">
          Glisse sur la forme d'onde pour créer une réplique, ou clique sur une réplique pour la modifier.
        </p>
      {/if}

      <h3 class="espace-haut">Personnages</h3>
      {#each personnages as perso (perso.id)}
        <div class="ligne personnage">
          <span class="puce" style:--c={couleurDe(personnages, perso.id)}></span>
          <input
            value={perso.nom}
            oninput={(e) => {
              perso.nom = (e.currentTarget as HTMLInputElement).value;
              changer();
            }}
          />
          <span class="mono discret petit">{perso.id}</span>
          <span class="discret petit">{nombreRepliques(perso.id)} répl.</span>
          <button class="discret petit" onclick={() => retirerPersonnage(perso.id)} aria-label="Retirer {perso.nom}">✕</button>
        </div>
      {/each}
      <form
        class="ligne"
        onsubmit={(e) => {
          e.preventDefault();
          ajouterPersonnage();
        }}
      >
        <input bind:value={nouveauNom} placeholder="Nouveau personnage" />
        <button type="submit" disabled={!nouveauNom.trim()}>Ajouter</button>
      </form>
    </section>
  </div>

  <div class="ligne barre">
    <button
      class="lecture"
      onclick={basculerLecture}>{enLecture ? "❚❚" : "▶"}</button
    >
    <span class="mono">{formaterTemps(position)} / {formaterTemps(duree)}</span>
    <span class="discret petit">Entendre :</span>
    <button class="petit" class:actif={entendre === "voice"} onclick={() => basculerEcoute("voice")} disabled={!d.lecture.voice}>Voice</button>
    <button class="petit" class:actif={entendre === "original"} onclick={() => basculerEcoute("original")} disabled={!d.lecture.mix}>Original</button>
    <span class="separateur"></span>
    <button
      class="petit"
      class:actif={apercuSurvol}
      title="Montre la réplique sous la souris"
      onclick={() => memoriser("survol", (apercuSurvol = !apercuSurvol))}>Aperçu au survol</button
    >
    <button
      class="petit"
      class:actif={sonImage}
      title="Fait entendre le son à chaque image avec ← et →"
      onclick={() => memoriser("son-image", (sonImage = !sonImage))}>Son image par image</button
    >
    <span class="separateur"></span>
    <button class="petit" onclick={() => editeur?.zoomArriere()}>−</button>
    <button class="petit" onclick={() => editeur?.zoomAvant()}>+</button>
    <button class="petit" onclick={() => editeur?.toutVoir()}>Tout</button>
    <span class="espaceur"></span>
    <button class="petit" onclick={() => selectionner(nouvelleReplique(position, Math.min(duree, position + 1500)).id)}>
      + Réplique au curseur <kbd>N</kbd>
    </button>
    <button class="petit" onclick={detecter} disabled={!tamponVoice}>Détecter la parole</button>
    <button
      class="petit"
      onclick={() => ouvert.action(() => api.transcrire(p.id))}
      disabled={!d.wav.voice || transcriptionEnCours || !studio.serveur?.outils.faster_whisper}
      title={d.wav.voice ? "Transcription avec horodatage mot par mot (faster-whisper)" : "Il faut une voice séparée (étape 3)"}
    >
      Transcrire (Whisper)
    </button>
    {#if transcription}
      {#if repliques.length === 0}
        <button class="petit" onclick={creerDepuisTranscription}>Créer depuis la transcription</button>
      {:else}
        <button class="petit" onclick={remplirTextes}>Remplir les textes vides</button>
      {/if}
    {/if}
    <button
      class="petit"
      onclick={calerToutes}
      disabled={!sansMots}
      title="Temps des mots pour la bande rythmo, sur les répliques qui n'en ont pas (les corrections à la main sont gardées)"
    >
      Caler les mots{sansMots ? ` (${sansMots})` : ""}
    </button>
  </div>
  {#if transcriptionEnCours && tacheTranscription}<BarreTache tache={tacheTranscription} />{/if}
  {#if tacheTranscription?.etat === "erreur"}<BarreTache tache={tacheTranscription} />{/if}
  {#if detection}<p class="message info">{detection}</p>{/if}

  <EditeurRepliques
    bind:this={editeur}
    tampon={tamponVoice}
    dureeMs={duree}
    {repliques}
    {personnages}
    {selection}
    {selectionnees}
    {position}
    {enLecture}
    survol={apercuSurvol}
    onselect={(id, ajouter) => selectionner(id, false, ajouter)}
    onmenu={ouvrirMenu}
    onchange={(id, debut, fin) => modifierReplique(id, { debut_ms: debut, fin_ms: fin })}
    onfin={finGlisser}
    oncreate={(debut, fin) => selectionner(nouvelleReplique(debut, fin).id)}
    onseek={(ms, glisse) => deplacerTete(ms, glisse)}
    onmots={(id, mots) => {
      const r = repliques.find((x) => x.id === id);
      if (r) r.mots = mots;
      sale = true;
    }}
    {effetChoisi}
    {typeNouvelEffet}
    oneffets={(id, effets) => {
      const r = repliques.find((x) => x.id === id);
      if (r) r.effets = effets;
      sale = true;
    }}
    onchoisirEffet={(i) => (effetChoisi = i)}
    onjouer={(debut, fin) => {
      arreterTest();
      lecteur.jouer(debut, fin);
      enLecture = true;
    }}
  />
  <p class="discret petit">
    <kbd>Espace</kbd> lecture · <kbd>←</kbd> <kbd>→</kbd> image par image (<kbd>Maj</kbd> : 1 s) · <kbd>Entrée</kbd> écouter la réplique (<kbd>Maj</kbd> : tester l'effet choisi sur la voix de test) ·
    <kbd>↑</kbd> <kbd>↓</kbd> réplique précédente / suivante ·
    <kbd>1</kbd>…<kbd>9</kbd> personnage · <kbd>F</kbd> fusionner avec la suivante (<kbd>Maj</kbd> : la précédente ; plusieurs
    sélectionnées : toutes) · <kbd>C</kbd> couper en deux à la tête de lecture · <kbd>Ctrl</kbd> ou <kbd>Maj</kbd> + clic : sélection
    multiple · clic droit : actions · <kbd>Suppr</kbd> supprimer · <kbd>Ctrl</kbd> + molette : zoom · mots (sous la forme d'onde) :
    glisser une frontière, un bord ou un mot (<kbd>Alt</kbd> + frontière : séparer deux mots collés), clic pour l'écouter · effets
    (sous les mots) : glisser dans une place vide pour poser le type choisi dans le panneau, calé sur les mots (<kbd>Alt</kbd> : sans aimant), clic pour le
    choisir, <kbd>Suppr</kbd> pour le retirer
  </p>

  <table class="liste">
    <thead>
      <tr><th>#</th><th>Personnage</th><th>Début</th><th>Fin</th><th>Durée</th><th>Texte</th><th></th></tr>
    </thead>
    <tbody>
      {#each triees as r (r.id)}
        {@const pbs = problemesDe(r.id)}
        <tr
          class:choisie={cibles.includes(r.id)}
          onclick={(e) => selectionner(r.id, true, e.ctrlKey || e.metaKey || e.shiftKey)}
          oncontextmenu={(e) => {
            e.preventDefault();
            const t = position > r.debut_ms && position < r.fin_ms ? position : (r.debut_ms + r.fin_ms) / 2;
            ouvrirMenu(r.id, t, e.clientX, e.clientY);
          }}
        >
          <td class="mono discret">{r.id}</td>
          <td>
            <span class="puce" style:--c={couleurDe(personnages, r.personnage)}></span>
            {personnages.find((x) => x.id === r.personnage)?.nom ?? "—"}
          </td>
          <td class="mono">{formaterTemps(r.debut_ms)}</td>
          <td class="mono">{formaterTemps(r.fin_ms)}</td>
          <td class="mono discret">{((r.fin_ms - r.debut_ms) / 1000).toFixed(2)} s</td>
          <td class="texte">{r.texte || "—"}</td>
          <td title={pbs.map((x) => x.message).join("\n")}>
            {#if pbs.some((x) => x.grave)}<span class="erreur">●</span>{:else if pbs.length}<span class="attention">●</span>{/if}
          </td>
        </tr>
      {:else}
        <tr><td colspan="7" class="discret">Aucune réplique.</td></tr>
      {/each}
    </tbody>
  </table>

  {#if menu}
    {@const m = menu}
    <!-- fond invisible : un clic ailleurs ferme le menu -->
    <div
      class="voile"
      role="presentation"
      onpointerdown={() => (menu = null)}
      oncontextmenu={(e) => {
        e.preventDefault();
        menu = null;
      }}
    ></div>
    <div class="menu" role="menu" style:left="{m.x}px" style:top="{m.y}px">
      {#if m.id === null}
        <button role="menuitem" onclick={() => action(() => selectionner(nouvelleReplique(m.ms, Math.min(duree, m.ms + 1500)).id))}>
          Nouvelle réplique ici <kbd>N</kbd>
        </button>
      {:else}
        <div class="titre-menu discret petit">
          {cibles.length >= 2 ? `${cibles.length} répliques sélectionnées` : `Réplique ${m.id}`}
        </div>
        {#if cibles.length === 1 && choisie}
          <button role="menuitem" onclick={() => action(() => lireReplique(choisie))}>Écouter <kbd>Entrée</kbd></button>
        {/if}
        {#if cibles.length >= 2}
          <button role="menuitem" disabled={!fusionPossible} onclick={() => action(fusionnerSelection)}>
            Fusionner les {cibles.length} répliques <kbd>F</kbd>
          </button>
          {#if !fusionPossible}<p class="petit discret note">Elles doivent se suivre, sans autre réplique entre elles.</p>{/if}
        {:else}
          <button role="menuitem" disabled={!voisine("precedente", m.id)} onclick={() => action(() => fusionner(m.id!, "precedente"))}>
            Fusionner avec la précédente <kbd>Maj</kbd>+<kbd>F</kbd>
          </button>
          <button role="menuitem" disabled={!voisine("suivante", m.id)} onclick={() => action(() => fusionner(m.id!, "suivante"))}>
            Fusionner avec la suivante <kbd>F</kbd>
          </button>
          <button role="menuitem" disabled={!coupable(m.id, m.ms)} onclick={() => action(() => couper(m.id!, m.ms))}>
            Couper ici, à {formaterTemps(m.ms)} <kbd>C</kbd>
          </button>
        {/if}
        {#if personnages.length}
          <div class="titre-menu discret petit">Personnage</div>
          {#each personnages as perso, i (perso.id)}
            <button role="menuitem" onclick={() => action(() => attribuer(cibles, perso.id))}>
              <span class="puce" style:--c={couleurDe(personnages, perso.id)}></span>{perso.nom}
              {#if i < 9}<kbd>{i + 1}</kbd>{/if}
            </button>
          {/each}
        {/if}
        <button role="menuitem" class="danger" onclick={() => action(() => supprimer(cibles))}>
          Supprimer{cibles.length >= 2 ? ` les ${cibles.length}` : ""} <kbd>Suppr</kbd>
        </button>
      {/if}
    </div>
  {/if}
{/if}

<style>
  .haut {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(320px, 0.9fr);
    gap: 14px;
    align-items: start;
    margin-bottom: 12px;
  }
  video {
    width: 100%;
    max-height: 38vh;
    background: #000;
    border-radius: var(--rayon);
    display: block;
  }
  .sans-video {
    aspect-ratio: 16 / 9;
    background: #000;
    border-radius: var(--rayon);
    display: grid;
    place-items: center;
  }
  .detail {
    gap: 10px;
  }
  .video {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .effets {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .effet {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 6px 8px;
    border: 1px solid var(--bordure);
    border-left: 3px solid var(--c);
    border-radius: var(--rayon-petit);
    cursor: pointer;
  }
  .effet .ligne {
    flex-wrap: nowrap;
  }
  .effet.choisi {
    border-color: var(--texte-2);
    border-left-color: var(--c);
    background: var(--panneau-2);
  }
  .effet .plage {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .effet .intensite input {
    flex: 1;
    min-width: 0;
    accent-color: var(--c);
  }
  .effet .intensite .valeur {
    width: 3.5em;
    text-align: right;
  }
  .effet .puce {
    width: 10px;
    height: 10px;
    border-radius: 3px;
    background: var(--c);
  }
  .ligne.mots {
    border-top: 1px solid var(--bordure);
    padding-top: 8px;
  }
  .espace-haut {
    margin-top: 6px;
  }
  .personnages-choix {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .puce {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--c);
    flex-shrink: 0;
  }
  .personnage input {
    flex: 1;
  }
  .barre {
    margin-bottom: 8px;
  }
  .lecture {
    min-width: 44px;
    justify-content: center;
  }
  .separateur {
    width: 1px;
    height: 20px;
    background: var(--bordure-forte);
    margin: 0 4px;
  }
  .liste {
    margin-top: 14px;
  }
  .liste tr {
    cursor: pointer;
  }
  .liste tr:hover td {
    background: var(--fond-2);
  }
  .liste tr.choisie td {
    background: var(--panneau-2);
  }
  .texte {
    max-width: 420px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .etat-enregistrement {
    align-self: center;
  }
  .voile {
    position: fixed;
    inset: 0;
    z-index: 40;
  }
  .menu {
    position: fixed;
    z-index: 41;
    min-width: 250px;
    display: flex;
    flex-direction: column;
    padding: 5px;
    background: var(--panneau-2);
    border: 1px solid var(--bordure-forte);
    border-radius: var(--rayon-petit);
    box-shadow: var(--ombre);
  }
  .menu button {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    justify-content: flex-start;
    background: none;
    border: none;
    padding: 6px 8px;
    border-radius: var(--rayon-petit);
    text-align: left;
  }
  .menu button:hover:not(:disabled) {
    background: var(--fond-2);
  }
  .menu button:disabled {
    opacity: 0.45;
  }
  .menu kbd {
    margin-left: auto;
  }
  .menu .danger {
    color: var(--erreur, #d9665b);
  }
  .titre-menu {
    padding: 6px 8px 2px;
    border-top: 1px solid var(--bordure);
    margin-top: 4px;
  }
  .titre-menu:first-child {
    border-top: none;
    margin-top: 0;
  }
  .note {
    margin: 0 8px 4px;
  }
</style>
