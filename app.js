/* =====================================================================
   ÇA VA DISJONCTER !  —  logique de l'application (version 2)
   Connexion par identifiant · classes séparées · comptes créés par le
   formateur. Site statique + Supabase, aucune étape de compilation.
   ===================================================================== */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.112.3";

/* ------------------------------------------------------------------ */
/* 0. Configuration                                                     */
/* ------------------------------------------------------------------ */
const CFG = window.CONFIG || {};
const CLE = CFG.SUPABASE_CLE || CFG.SUPABASE_ANON_KEY || "";
const DOMAINE = (CFG.DOMAINE_IDENTIFIANT || "eleves.disjoncter.fr").replace(/^@/, "");

const CONFIG_OK =
  typeof CFG.SUPABASE_URL === "string" &&
  CFG.SUPABASE_URL.startsWith("https://") &&
  !CFG.SUPABASE_URL.includes("VOTRE-PROJET") &&
  typeof CLE === "string" && CLE.length > 20 && !CLE.includes("VOTRE_CLE");

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

if (!CONFIG_OK) {
  $("#loader").hidden = true;
  $("#setup").hidden = false;
  throw new Error("Configuration Supabase manquante");
}

const sb = createClient(CFG.SUPABASE_URL, CLE);

/* Second client, volontairement sans mémoire de session : il sert au
   formateur à créer des comptes sans que sa propre session soit remplacée. */
const sbCreation = createClient(CFG.SUPABASE_URL, CLE, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

/* Colonnes demandées à la base pour les travaux et les examens.
   On les nomme une par une pour laisser « corriges » hors de portée
   des apprenants — mais alors TOUTE colonne oubliée ici devient
   invisible dans l'application, sans la moindre erreur. C'est ce qui
   a fait disparaître les pièces jointes des travaux à rendre :
   « documents » manquait à l'appel. */
const COLS_EXO = "id,titre,consigne,attend_texte,attend_lien,questions,rang,publie,"
               + "classes,documents,lien,date_limite,cree_le,maj_le";
const COLS_EXAM = "id,titre,consigne,duree_minutes,questions,publie,classes,"
                + "documents,demande_fichier,cree_le,maj_le";

/* ------------------------------------------------------------------ */
/* 1. État                                                              */
/* ------------------------------------------------------------------ */
const S = {
  user: null, profil: null,
  classes: [], rubriques: [], cours: [], exercices: [], examens: [],
  rendus: [], tentatives: [], profils: [],
  onglet: "accueil",
  rubrique: null,          // code de la rubrique affichée
  filtres: { cours: "*", exercices: "*", examens: "*", travaux: "*", eleves: "*" },
  examEnCours: null,
};

const estFormateur = () => S.profil && S.profil.role === "formateur";
const maClasse = () => (S.profil ? S.profil.classe : null);

/* ------------------------------------------------------------------ */
/* 2. Utilitaires                                                       */
/* ------------------------------------------------------------------ */
function esc(v) {
  return String(v == null ? "" : v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** « Léa Martin » → « lea.martin » */
function identifiantDepuis(nom) {
  return String(nom || "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.+|\.+$/g, "");
}

function initiales(nom) {
  const mots = String(nom || "").trim().split(/\s+/).filter(Boolean);
  if (!mots.length) return "–";
  if (mots.length === 1) return mots[0].slice(0, 2).toUpperCase();
  return (mots[0][0] + mots[mots.length - 1][0]).toUpperCase();
}

const prenomDe = (nom) => String(nom || "").trim().split(/\s+/)[0] || "";

function messageModale(texte, kind) {
  const m = $("#modal-msg");
  if (!m) return false;
  m.textContent = texte;
  m.dataset.kind = kind || "erreur";
  m.hidden = false;
  m.scrollIntoView({ block: "nearest" });
  return true;
}
function cacherMessageModale() {
  const m = $("#modal-msg");
  if (m) m.hidden = true;
}

let toastTimer = null;
function toast(message, kind) {
  /* Une erreur survenue dans une fenêtre de saisie ne doit JAMAIS passer par
     la bulle qui s'efface : on l'affiche dans la fenêtre, où elle reste. */
  const dlg = $("#modal");
  if (kind === "erreur" && dlg && dlg.open && messageModale(message, "erreur")) return;
  const t = $("#toast");
  t.textContent = message;
  t.dataset.kind = kind || "info";
  t.hidden = false;
  clearTimeout(toastTimer);
  if (kind === "erreur") {
    /* Une erreur reste affichée jusqu'à ce qu'on la ferme : hors de question
       qu'un message important disparaisse avant d'avoir été lu. */
    t.textContent = message + "   ✕";
    t.onclick = () => { t.hidden = true; };
    t.title = "Cliquez pour fermer";
  } else {
    t.onclick = null;
    t.title = "";
    toastTimer = setTimeout(() => { t.hidden = true; }, 2800);
  }
}

function messageErreur(e) {
  const m = (e && (e.message || e.error_description)) || String(e);
  if (/Invalid login credentials/i.test(m)) return "Identifiant ou mot de passe incorrect.";
  if (/Email not confirmed/i.test(m)) return "Ce compte n'est pas encore activé. Prévenez votre formateur.";
  if (/User already registered/i.test(m)) return "Un compte existe déjà avec cet identifiant.";
  if (/Password should be at least/i.test(m)) return "Le mot de passe doit faire au moins 6 caractères.";
  if (/Compte non autorisé/i.test(m)) return "Ce compte n'a pas été autorisé par le formateur.";
  if (/Signups not allowed|signup_disabled/i.test(m))
    return "Les inscriptions sont désactivées dans Supabase. Réactivez « Allow new users to sign up » (Authentication → Sign In / Providers → Email) : c'est ce réglage qui permet au formateur de créer les comptes.";
  if (/email.*rate limit|over_email_send_rate_limit/i.test(m))
    return "Supabase a atteint sa limite d'emails. Vérifiez que « Confirm email » est bien désactivé.";
  if (/For security purposes|after \d+ seconds/i.test(m))
    return "Deux opérations trop rapprochées. Patientez une minute, puis réessayez.";
  if (/rate limit|too many/i.test(m)) return "Trop de tentatives, réessayez dans quelques instants.";
  if (/Failed to fetch|NetworkError|load failed/i.test(m))
    return "Impossible de joindre le serveur. Vérifiez votre connexion internet.";
  if (/Bucket not found/i.test(m))
    return "L'espace de stockage des fichiers n'existe pas dans cette base. "
         + "Le script migration-v3.sql n'a pas été exécuté, ou il l'a été sur un autre projet Supabase.";
  if (/row-level security|Unauthorized|new row violates/i.test(m))
    return "Le dépôt du fichier a été refusé par la base de données. "
         + "Vérifiez que migration-v3.sql a bien été exécuté sur CE projet Supabase, "
         + "et que vous êtes bien connectée avec un compte formateur.";
  if (/maximum allowed size|Payload too large|entity too large/i.test(m))
    return "Ce fichier est trop volumineux (25 Mo maximum).";
  if (/resource already exists|Duplicate/i.test(m))
    return "Un fichier du même nom existe déjà. Renommez-le et réessayez.";
  if (/mime type|not allowed/i.test(m))
    return "Ce type de fichier n'est pas accepté par l'espace de stockage.";
  if (/function .* does not exist|schema cache/i.test(m))
    return "Une fonction manque dans la base de données. "
         + "Le script SQL de cette version n'a probablement pas été exécuté jusqu'au bout.";
  // « column exercices.date_limite does not exist » ne dit rien à
  // personne. Le site demande une colonne que la base n'a pas encore :
  // il manque une migration, et on nomme laquelle.
  const colonne = m.match(/column ([a-z_]+)\.([a-z_]+) does not exist/i);
  if (colonne) {
    const SCRIPTS = {
      date_limite: "migration-v9.sql",
      lien: "migration-v8.sql",
      demande_fichier: "migration-v5.sql",
      documents: "migration-v3.sql",
      sections: "migration-v5.sql",
      rubrique: "migration-v7.sql",
      classes: "migration-v4.sql",
      fichiers: "migration-v4.sql",
    };
    const script = SCRIPTS[colonne[2]];
    return `La base de données n'a pas encore la colonne « ${colonne[2]} », que `
         + `cette version du site réclame.\n\n`
         + (script
            ? `Il manque le script ${script} : collez-le dans le SQL Editor de `
            + `Supabase, cliquez Run, puis rechargez cette page. Vos données ne `
            + `risquent rien, un script de migration ne supprime jamais.`
            : `Passez le script SQL livré avec cette version dans le SQL Editor `
            + `de Supabase, puis rechargez cette page.`);
  }
  if (/permission denied for column ([a-z_]+)/i.test(m)) {
    const c = m.match(/permission denied for column ([a-z_]+)/i)[1];
    return `La base refuse de laisser lire la colonne « ${c} ». Le script SQL de `
         + `cette version a été passé à moitié : repassez-le en entier dans le `
         + `SQL Editor de Supabase, il se relance sans risque.`;
  }
  return m;
}

function dateCourte(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "2-digit" });
}

/* ---------------- dates limites ----------------
   Le formateur choisit un jour ; la date limite est ce jour-là à
   23 h 59, heure de son appareil. On ne lui demande pas une heure :
   « à rendre pour le 15 » veut dire le 15 au soir, pas le 15 à
   minuit pile, ce qui retirerait une journée sans prévenir. */

/** « 2027-01-15 » (valeur d'un champ date) → instant ISO de fin de journée. */
function finDeJournee(valeurJour) {
  if (!valeurJour) return null;
  const [a, m, j] = valeurJour.split("-").map(Number);
  if (!a || !m || !j) return null;
  return new Date(a, m - 1, j, 23, 59, 59).toISOString();
}

/** Instant ISO → « 2027-01-15 », pour repeupler un champ date. */
function jourDe(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const deuxChiffres = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${deuxChiffres(d.getMonth() + 1)}-${deuxChiffres(d.getDate())}`;
}

/** « lundi 15 janvier, 23 h 59 » — lisible, sans ambiguïté sur l'heure. */
function dateLimiteLisible(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const jour = d.toLocaleDateString("fr-FR",
    { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const h = d.getHours(), mn = d.getMinutes();
  return `${jour} à ${h} h ${String(mn).padStart(2, "0")}`;
}

function limiteDepassee(exo) {
  return !!(exo && exo.date_limite && new Date(exo.date_limite).getTime() < Date.now());
}

/** « dans 3 jours », « demain », « aujourd'hui » — ou null si c'est passé. */
function tempsRestant(iso) {
  if (!iso) return null;
  const reste = new Date(iso).getTime() - Date.now();
  if (reste < 0) return null;
  const jours = Math.floor(reste / 86400000);
  if (jours >= 2) return `dans ${jours} jours`;
  if (jours === 1) return "demain";
  const heures = Math.floor(reste / 3600000);
  if (heures >= 2) return `dans ${heures} heures`;
  return "dans moins de 2 heures";
}

function mmss(secondes) {
  const s = Math.max(0, Math.round(secondes));
  return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
}

function nomDe(id) {
  const p = S.profils.find((x) => x.id === id);
  return p ? (p.nom || p.identifiant || "sans nom") : "compte supprimé";
}
function classeDe(id) {
  const p = S.profils.find((x) => x.id === id);
  return p ? p.classe : null;
}

function avecDelai(promesse, secondes) {
  return Promise.race([
    promesse,
    new Promise((_, rej) => setTimeout(() => rej(new Error(
      "Le serveur n'a pas répondu. Vérifiez votre connexion internet, puis réessayez."
    )), secondes * 1000)),
  ]);
}

const codesClasses = () => S.classes.map((c) => c.code);
const libelleClasse = (code) => {
  const c = S.classes.find((x) => x.code === code);
  return c ? c.libelle : (code || "—");
};

/* ------------------------------------------------------------------ */
/* 3. Modale et champs                                                  */
/* ------------------------------------------------------------------ */
function ouvrirModale({ titre, corps, okLabel = "Enregistrer", onOk }) {
  const dlg = $("#modal");
  $("#modal-titre").textContent = titre;
  const body = $("#modal-body");
  body.innerHTML = "";
  body.append(corps);
  $("#modal-ok").textContent = okLabel;
  cacherMessageModale();

  const fermer = () => { if (dlg.open) dlg.close(); };
  $("#modal-annuler").onclick = fermer;
  $("#modal-ok").onclick = async () => {
    const b = $("#modal-ok");
    const avant = b.textContent;
    b.disabled = true;
    b.textContent = "Enregistrement…";
    cacherMessageModale();
    try {
      const ok = await onOk();
      if (ok !== false) fermer();
    } catch (e) {
      messageModale(messageErreur(e), "erreur");
    } finally {
      b.disabled = false;
      b.textContent = avant;
    }
  };
  dlg.showModal();
  // Le curseur se place dans le premier champ — mais tout de suite, et
  // seulement si personne n'a déjà pris la main. Un focus différé volait
  // la frappe de qui commençait à écrire ailleurs dans les premiers
  // instants : le texte atterrissait alors dans le mauvais champ.
  const premier = body.querySelector("input, textarea, select");
  if (premier && !body.contains(document.activeElement)) premier.focus();
}

function champ({ label, type = "text", value = "", placeholder = "", hint = "", min }) {
  const wrap = document.createElement("div");
  wrap.className = "field";
  const id = "f" + Math.random().toString(36).slice(2, 8);
  const ctrl = type === "textarea" ? document.createElement("textarea") : document.createElement("input");
  if (type !== "textarea") ctrl.type = type;
  if (min != null) ctrl.min = min;
  ctrl.className = "input";
  ctrl.id = id;
  ctrl.value = value == null ? "" : value;
  ctrl.placeholder = placeholder;
  wrap.innerHTML = `<label for="${id}">${esc(label)}</label>`;
  wrap.append(ctrl);
  if (hint) {
    const h = document.createElement("p");
    h.className = "hint";
    h.textContent = hint;
    wrap.append(h);
  }
  wrap.ctrl = ctrl;
  return wrap;
}

function caseACocher(label, checked) {
  const l = document.createElement("label");
  l.className = "check";
  const i = document.createElement("input");
  i.type = "checkbox";
  i.checked = !!checked;
  l.append(i, document.createTextNode(" " + label));
  l.ctrl = i;
  return l;
}

function choixClasse(valeur) {
  const wrap = document.createElement("div");
  wrap.className = "field";
  const id = "c" + Math.random().toString(36).slice(2, 8);
  const sel = document.createElement("select");
  sel.className = "input";
  sel.id = id;
  S.classes.forEach((c) => {
    const o = document.createElement("option");
    o.value = c.code;
    o.textContent = c.libelle;
    if (c.code === valeur) o.selected = true;
    sel.append(o);
  });
  wrap.innerHTML = `<label for="${id}">Classe</label>`;
  wrap.append(sel);
  wrap.ctrl = sel;
  return wrap;
}

/** Cases à cocher EEB / CAP / TEBCC pour un contenu */
function choixClasses(valeurs) {
  const wrap = document.createElement("div");
  wrap.className = "field";
  wrap.innerHTML = `<label>Classes concernées</label>`;
  const row = document.createElement("div");
  row.className = "row wrap";
  const cases = S.classes.map((c) => {
    const l = caseACocher(c.libelle, (valeurs || []).includes(c.code));
    l.dataset.code = c.code;
    row.append(l);
    return l;
  });
  const aide = document.createElement("p");
  aide.className = "hint";
  aide.textContent = "Seuls les apprenants des classes cochées verront ce contenu.";
  wrap.append(row, aide);
  wrap.lire = () => cases.filter((l) => l.ctrl.checked).map((l) => l.dataset.code);
  return wrap;
}

/* ------------------------------------------------------------------ */
/* 3 bis. Pièces jointes                                                */
/* ------------------------------------------------------------------ */
const SEAU = "documents";
const TAILLE_MAX = 25 * 1024 * 1024;

function nomDeFichierSur(nom) {
  const propre = String(nom || "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return propre || "fichier";
}

function poids(octets) {
  if (!octets && octets !== 0) return "";
  if (octets < 1024) return octets + " o";
  if (octets < 1024 * 1024) return Math.round(octets / 1024) + " Ko";
  return (octets / 1024 / 1024).toFixed(1).replace(".", ",") + " Mo";
}

function iconeFichier(nom) {
  const e = String(nom || "").split(".").pop().toLowerCase();
  if (e === "pdf") return "📕";
  if (["doc", "docx", "odt", "rtf"].includes(e)) return "📘";
  if (["ppt", "pptx", "odp"].includes(e)) return "📙";
  if (["xls", "xlsx", "ods", "csv"].includes(e)) return "📗";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "heic"].includes(e)) return "🖼️";
  if (["mp4", "mov", "avi", "mkv", "webm"].includes(e)) return "🎬";
  if (["zip", "rar", "7z"].includes(e)) return "🗜️";
  return "📎";
}

async function televerser(prefixe, fichier) {
  const chemin = prefixe + "/" + Date.now() + "-" + nomDeFichierSur(fichier.name);
  const { error } = await sb.storage.from(SEAU).upload(chemin, fichier, { upsert: false });
  if (error) throw error;
  return { nom: fichier.name, chemin, taille: fichier.size };
}

/** Tous les fichiers d'un cours : ceux de la fiche ET ceux des sous-parties. */
function cheminsDuCours(c) {
  const liste = (c.documents || []).map((d) => d.chemin);
  (c.sections || []).forEach((s) =>
    (s.documents || []).forEach((d) => liste.push(d.chemin)));
  return liste.filter(Boolean);
}

/** Les fichiers déposés par les apprenants sur un travail à rendre. */
function cheminsDesRendus(exerciceId) {
  return S.rendus.filter((r) => r.exercice_id === exerciceId)
    .flatMap((r) => (r.fichiers || []).map((d) => d.chemin)).filter(Boolean);
}

/** Les copies déposées pendant une épreuve. */
function cheminsDesCopies(examenId) {
  return S.tentatives.filter((t) => t.examen_id === examenId)
    .flatMap((t) => (t.fichiers || []).map((d) => d.chemin)).filter(Boolean);
}

async function retirerFichiers(chemins) {
  if (!chemins || !chemins.length) return;
  try { await sb.storage.from(SEAU).remove(chemins); } catch (e) { /* sans importance */ }
}

/** Ouvre un document dans un nouvel onglet, via un lien temporaire signé. */
/**
 * Ouvre un fichier, ou le télécharge quand on le demande.
 *
 * La distinction compte surtout sur iPhone et iPad : un PDF ouvert
 * dans le navigateur y reste, et l'apprenant ne sait pas comment le
 * garder. En demandant le téléchargement à Supabase, le fichier
 * arrive avec une en-tête « attachment » et l'appareil propose de
 * l'enregistrer ou de le partager.
 */
async function ouvrirFichier(chemin, bouton, options) {
  const { telecharger = false, nom = "" } = options || {};
  const avant = bouton ? bouton.textContent : null;
  if (bouton) {
    bouton.disabled = true;
    bouton.textContent = telecharger ? "…" : "…";
  }
  const reglages = telecharger && nom ? { download: nom } : undefined;
  const { data, error } = await sb.storage.from(SEAU)
    .createSignedUrl(chemin, 3600, reglages);
  if (bouton) { bouton.disabled = false; if (avant !== null) bouton.textContent = avant; }
  if (error || !data) return toast(messageErreur(error || new Error("Fichier introuvable")), "erreur");
  window.open(data.signedUrl, "_blank", "noopener");
}

/** Liste cliquable des pièces jointes d'un contenu. */
function listeDocuments(docs, etiquette) {
  const wrap = document.createElement("div");
  wrap.className = "docs";
  if (!docs || !docs.length) return wrap;
  if (etiquette) {
    const t = document.createElement("div");
    t.className = "docs-titre";
    t.textContent = etiquette;
    wrap.append(t);
  }
  docs.forEach((d) => {
    const ligne = document.createElement("div");
    ligne.className = "doc";

    const tete = document.createElement("div");
    tete.className = "doc-tete";
    const ic = document.createElement("span");
    ic.className = "doc-ic";
    ic.textContent = iconeFichier(d.nom);
    const nom = document.createElement("span");
    nom.className = "doc-nom";
    nom.textContent = d.nom;
    const t = document.createElement("span");
    t.className = "doc-taille";
    t.textContent = poids(d.taille);
    tete.append(ic, nom, t);

    // Deux gestes distincts plutôt qu'un seul ambigu : sur iPhone,
    // « ouvrir » laisse le document dans le navigateur et l'apprenant
    // ne sait pas comment le conserver.
    const actions = document.createElement("div");
    actions.className = "doc-actions";
    const bOuvrir = document.createElement("button");
    bOuvrir.type = "button";
    bOuvrir.className = "btn btn-ghost btn-sm";
    bOuvrir.textContent = "Ouvrir";
    bOuvrir.title = "Ouvrir " + d.nom;
    bOuvrir.onclick = () => ouvrirFichier(d.chemin, bOuvrir);
    const bCharger = document.createElement("button");
    bCharger.type = "button";
    bCharger.className = "btn btn-ghost btn-sm";
    bCharger.textContent = "Télécharger";
    bCharger.title = "Enregistrer " + d.nom + " sur l'appareil";
    bCharger.onclick = () =>
      ouvrirFichier(d.chemin, bCharger, { telecharger: true, nom: d.nom });
    actions.append(bOuvrir, bCharger);

    ligne.append(tete, actions);
    wrap.append(ligne);
  });
  return wrap;
}

/**
 * Champ « pièces jointes » d'un formulaire.
 * lire() renvoie { gardes: [docs conservés], nouveaux: [File], retires: [chemins] }
 */
function zoneFichiers(documents, { label = "Documents joints", aide } = {}) {
  const wrap = document.createElement("div");
  wrap.className = "field";
  wrap.innerHTML = `<label>${esc(label)}</label>`;

  const gardes = (documents || []).slice();
  const retires = [];
  const nouveaux = [];

  const liste = document.createElement("div");
  liste.className = "docs-edit";

  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.className = "fichier-input";
  input.id = "fi" + Math.random().toString(36).slice(2, 8);

  const bouton = document.createElement("label");
  bouton.className = "btn btn-ghost btn-sm fichier-btn";
  bouton.setAttribute("for", input.id);
  bouton.textContent = "+ Ajouter un fichier";

  function ligne(nom, taille, onOter, enAttente) {
    const l = document.createElement("div");
    l.className = "doc-edit";
    if (enAttente) l.dataset.attente = "true";
    const ic = document.createElement("span");
    ic.className = "doc-ic";
    ic.textContent = iconeFichier(nom);
    const n = document.createElement("span");
    n.className = "doc-nom";
    n.textContent = nom;
    const t = document.createElement("span");
    t.className = "doc-taille";
    t.textContent = (enAttente ? "à envoyer · " : "") + poids(taille);
    const x = document.createElement("button");
    x.type = "button";
    x.className = "btn btn-ghost btn-sm";
    x.textContent = "✕";
    x.title = "Retirer";
    x.onclick = onOter;
    l.append(ic, n, t, x);
    return l;
  }

  function dessiner() {
    liste.innerHTML = "";
    if (!gardes.length && !nouveaux.length) {
      const v = document.createElement("p");
      v.className = "hint";
      v.textContent = "Aucun document pour l'instant.";
      liste.append(v);
    }
    gardes.forEach((d, i) => liste.append(ligne(d.nom, d.taille, () => {
      retires.push(d.chemin); gardes.splice(i, 1); dessiner();
    })));
    nouveaux.forEach((f, i) => liste.append(ligne(f.name, f.size, () => {
      nouveaux.splice(i, 1); dessiner();
    }, true)));
  }

  input.onchange = () => {
    Array.from(input.files || []).forEach((f) => {
      if (f.size > TAILLE_MAX) {
        toast(`« ${f.name} » dépasse 25 Mo et ne peut pas être envoyé.`, "erreur");
        return;
      }
      nouveaux.push(f);
    });
    input.value = "";
    dessiner();
  };

  dessiner();
  wrap.append(liste, bouton, input);
  const h = document.createElement("p");
  h.className = "hint";
  h.textContent = aide || "PDF, Word, diaporamas, images… jusqu'à 25 Mo par fichier.";
  wrap.append(h);

  wrap.lire = () => ({ gardes, nouveaux, retires });
  return wrap;
}

/** Envoie les fichiers en attente et renvoie la liste complète à enregistrer. */
async function finaliserFichiers(prefixe, lecture) {
  const envoyes = [];
  for (const f of lecture.nouveaux) {
    try {
      envoyes.push(await televerser(prefixe, f));
    } catch (err) {
      // Nommer le fichier fautif : « le dépôt a échoué » sans dire
      // lequel ni pourquoi oblige à tout recommencer à l'aveugle.
      const e = new Error(
        `Le fichier « ${f.name} » n'a pas pu être déposé.\n\n${messageErreur(err)}`);
      e.cause = err;
      throw e;
    }
  }
  await retirerFichiers(lecture.retires);
  return lecture.gardes.concat(envoyes);
}

/* ------------------------------------------------------------------ */
/* 4. Éditeur et rendu de QCM                                           */
/* ------------------------------------------------------------------ */
function editeurQcm(questions, corriges) {
  const zone = document.createElement("div");
  zone.className = "field";
  zone.innerHTML = `<label>Questions à choix multiple</label>`;

  const liste = document.createElement("div");
  liste.className = "qedit";
  const ajout = document.createElement("button");
  ajout.type = "button";
  ajout.className = "btn btn-ghost btn-sm";
  ajout.textContent = "+ Ajouter une question";
  ajout.style.alignSelf = "flex-start";

  const modele = (questions || []).map((q, i) => ({
    q: q.q || "",
    options: Array.isArray(q.options) && q.options.length ? q.options.slice() : ["", ""],
    correct: Number((corriges || [])[i] ?? 0),
  }));

  function dessiner() {
    liste.innerHTML = "";
    if (!modele.length) {
      const v = document.createElement("p");
      v.className = "hint";
      v.textContent = "Aucune question pour l'instant. Un travail peut très bien n'avoir aucun QCM.";
      liste.append(v);
    }
    modele.forEach((item, qi) => {
      const bloc = document.createElement("div");
      bloc.className = "qedit-item";

      const head = document.createElement("div");
      head.className = "qedit-head";
      const num = document.createElement("span");
      num.className = "qedit-num";
      num.textContent = "Q" + (qi + 1);
      const txt = document.createElement("input");
      txt.className = "input grow";
      txt.value = item.q;
      txt.placeholder = "Énoncé de la question";
      txt.oninput = () => { item.q = txt.value; };
      const del = document.createElement("button");
      del.type = "button";
      del.className = "btn btn-danger btn-sm";
      del.textContent = "Supprimer";
      del.onclick = () => { modele.splice(qi, 1); dessiner(); };
      head.append(num, txt, del);
      bloc.append(head);

      item.options.forEach((opt, oi) => {
        const ligne = document.createElement("div");
        ligne.className = "qedit-opt";
        const radio = document.createElement("input");
        radio.type = "radio";
        radio.name = "correct-" + qi;
        radio.checked = item.correct === oi;
        radio.title = "Bonne réponse";
        radio.onchange = () => { item.correct = oi; };
        const champOpt = document.createElement("input");
        champOpt.className = "input grow";
        champOpt.value = opt;
        champOpt.placeholder = "Réponse " + (oi + 1);
        champOpt.oninput = () => { item.options[oi] = champOpt.value; };
        const sup = document.createElement("button");
        sup.type = "button";
        sup.className = "btn btn-ghost btn-sm";
        sup.textContent = "✕";
        sup.disabled = item.options.length <= 2;
        sup.onclick = () => {
          item.options.splice(oi, 1);
          if (item.correct >= item.options.length) item.correct = 0;
          dessiner();
        };
        ligne.append(radio, champOpt, sup);
        bloc.append(ligne);
      });

      const plus = document.createElement("button");
      plus.type = "button";
      plus.className = "btn btn-ghost btn-sm";
      plus.textContent = "+ Réponse";
      plus.style.alignSelf = "flex-start";
      plus.onclick = () => { item.options.push(""); dessiner(); };
      const aide = document.createElement("p");
      aide.className = "hint";
      aide.textContent = "Cochez le rond de la bonne réponse.";
      bloc.append(plus, aide);
      liste.append(bloc);
    });
  }

  ajout.onclick = () => { modele.push({ q: "", options: ["", ""], correct: 0 }); dessiner(); };
  dessiner();
  zone.append(liste, ajout);

  zone.lire = () => {
    const propres = modele
      .map((m) => ({
        q: m.q.trim(),
        options: m.options.map((o) => o.trim()).filter((o) => o !== ""),
        correct: m.correct,
      }))
      .filter((m) => m.q !== "" && m.options.length >= 2);
    return {
      questions: propres.map((m) => ({ q: m.q, options: m.options })),
      corriges: propres.map((m) => Math.min(m.correct, m.options.length - 1)),
    };
  };
  return zone;
}

function rendreQcm(questions, { mode, reponses = {}, corriges = null, onChange = null }) {
  const zone = document.createElement("div");
  zone.className = "qcm";
  (questions || []).forEach((q, qi) => {
    const bloc = document.createElement("div");
    bloc.className = "question";
    const titre = document.createElement("div");
    titre.className = "q-titre";
    titre.textContent = (qi + 1) + ". " + (q.q || "");
    bloc.append(titre);

    const opts = document.createElement("div");
    opts.className = "options";
    (q.options || []).forEach((texte, oi) => {
      const o = document.createElement("div");
      o.className = "option" + (mode === "figee" ? " figee" : "");
      const choisi = Number(reponses[String(qi)]) === oi;
      if (choisi) o.dataset.selected = "true";
      if (corriges && Number(corriges[qi]) === oi) {
        o.dataset.correct = "true"; delete o.dataset.selected;
      } else if (corriges && choisi) {
        o.dataset.rate = "true"; delete o.dataset.selected;
      }
      const mark = document.createElement("span");
      mark.className = "option-mark";
      const t = document.createElement("span");
      t.className = "option-text";
      t.textContent = texte;
      o.append(mark, t);
      if (mode === "repondre") {
        o.onclick = () => {
          $$(".option", opts).forEach((x) => delete x.dataset.selected);
          o.dataset.selected = "true";
          reponses[String(qi)] = oi;
          if (onChange) onChange(reponses);
        };
      }
      opts.append(o);
    });
    bloc.append(opts);
    zone.append(bloc);
  });
  return zone;
}

/* ------------------------------------------------------------------ */
/* 5. Connexion rapide (mémorisée dans ce navigateur uniquement)        */
/* ------------------------------------------------------------------ */
const CLE_RAPIDE = "disjoncter-comptes";

function lireRapide() {
  try { return JSON.parse(localStorage.getItem(CLE_RAPIDE) || "[]"); }
  catch (e) { return []; }
}
function ecrireRapide(liste) {
  try { localStorage.setItem(CLE_RAPIDE, JSON.stringify(liste.slice(0, 6))); }
  catch (e) { /* navigation privée : on s'en passe */ }
}
function memoriserRapide(identifiant, nom, role) {
  const liste = lireRapide().filter((x) => x.identifiant !== identifiant);
  liste.unshift({ identifiant, nom, role });
  ecrireRapide(liste);
}

function dessinerRapide() {
  const liste = lireRapide();
  const zone = $("#rapide");
  const host = $("#rapide-liste");
  host.innerHTML = "";
  if (!liste.length) { zone.hidden = true; return; }
  zone.hidden = false;
  liste.forEach((c) => {
    const item = document.createElement("div");
    item.className = "rapide-item";
    item.dataset.r = c.role || "apprenant";
    item.title = c.nom || c.identifiant;

    const pastille = document.createElement("span");
    pastille.className = "pastille";
    pastille.textContent = initiales(c.nom || c.identifiant);
    const ident = document.createElement("span");
    ident.className = "ident";
    ident.textContent = c.identifiant;
    const oter = document.createElement("button");
    oter.type = "button";
    oter.className = "oter";
    oter.textContent = "×";
    oter.title = "Retirer de la liste";
    oter.onclick = (e) => {
      e.stopPropagation();
      ecrireRapide(lireRapide().filter((x) => x.identifiant !== c.identifiant));
      dessinerRapide();
    };

    item.append(pastille, ident, oter);
    item.onclick = () => {
      modeAuth = c.role === "formateur" ? "formateur" : "apprenant";
      majFormulaireAuth();
      $("#auth-id").value = c.identifiant;
      $("#auth-mdp").value = "";
      $("#auth-mdp").focus();
    };
    host.append(item);
  });
}

/* ------------------------------------------------------------------ */
/* 6. Authentification par identifiant                                  */
/* ------------------------------------------------------------------ */
let modeAuth = "apprenant";

function majFormulaireAuth() {
  const prof = modeAuth === "formateur";
  $("#onglet-apprenant").setAttribute("aria-selected", String(!prof));
  $("#onglet-formateur").setAttribute("aria-selected", String(prof));
  $("#gate-note").textContent = prof
    ? "Espace réservé aux enseignants."
    : "Accès réservé aux comptes créés par le formateur.";
}

function montrerMessageAuth(texte, kind) {
  const m = $("#gate-msg");
  m.textContent = texte;
  m.dataset.kind = kind || "erreur";
  m.hidden = false;
}
function cacherMessageAuth() { $("#gate-msg").hidden = true; }

/* Relire son mot de passe : indispensable sur un clavier de téléphone. */
$("#voir-mdp").onclick = () => {
  const champ = $("#auth-mdp");
  const bouton = $("#voir-mdp");
  const montrer = champ.type === "password";
  champ.type = montrer ? "text" : "password";
  bouton.textContent = montrer ? "🙈" : "👁";
  bouton.setAttribute("aria-pressed", String(montrer));
  const t = montrer ? "Masquer le mot de passe" : "Afficher le mot de passe";
  bouton.setAttribute("aria-label", t);
  bouton.title = t;
  champ.focus();
};

$("#onglet-apprenant").onclick = () => { modeAuth = "apprenant"; cacherMessageAuth(); majFormulaireAuth(); };
$("#onglet-formateur").onclick = () => { modeAuth = "formateur"; cacherMessageAuth(); majFormulaireAuth(); };

/**
 * identifiant saisi → adresse technique utilisée par Supabase.
 * On renvoie aussi ce qu'on a appris en chemin : cela permet de dire
 * précisément « cet identifiant n'existe pas » plutôt que de laisser
 * croire à un mot de passe erroné.
 */
async function emailPour(identifiant) {
  if (identifiant.includes("@")) {
    return { email: identifiant, connu: true, courriel: true };
  }
  // Si la base ne répond pas, il ne faut SURTOUT pas conclure que
  // l'identifiant est inconnu : on l'ignore, ce qui n'est pas la même
  // chose. Sans cette distinction, une panne de réseau se déguise en
  // faute de frappe et on cherche des heures du mauvais côté.
  const { data, error } = await sb.rpc("email_pour_identifiant", { p_identifiant: identifiant });
  if (error) return { email: identifiant + "@" + DOMAINE, connu: null, courriel: false, panne: error };
  return { email: data || identifiant + "@" + DOMAINE, connu: !!data, courriel: false };
}

$("#form-auth").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("#btn-auth");
  const identifiant = $("#auth-id").value.trim().toLowerCase();
  const mdp = $("#auth-mdp").value;
  cacherMessageAuth();

  if (!identifiant) {
    montrerMessageAuth("Merci d'indiquer votre identifiant.", "erreur");
    $("#auth-id").focus();
    return;
  }
  if (!mdp) {
    montrerMessageAuth("Merci d'indiquer votre mot de passe.", "erreur");
    $("#auth-mdp").focus();
    return;
  }

  btn.disabled = true;
  btn.textContent = "Un instant…";
  try {
    const { email, connu, courriel, panne } = await emailPour(identifiant);

    if (panne) {
      montrerMessageAuth(
        "Impossible de joindre la base de données. Votre identifiant n'est pas en "
        + "cause : c'est la connexion qui manque.\n\nVérifiez votre accès à Internet, "
        + "puis réessayez dans une minute. Si cela dure, le projet Supabase est "
        + "peut-être en pause — le tableau de bord Supabase le dira.", "erreur");
      return;
    }

    // Sur téléphone, le remplissage automatique glisse volontiers une
    // adresse email dans le champ « identifiant ».
    if (courriel && !identifiant.endsWith("@" + DOMAINE)) {
      montrerMessageAuth(
        "On se connecte avec un identifiant de la forme prenom.nom, pas avec une "
        + "adresse email.\n\nSi votre téléphone a rempli le champ tout seul, effacez-le "
        + "et saisissez votre identifiant à la main.", "erreur");
      return;
    }
    if (!connu) {
      montrerMessageAuth(
        `Aucun compte ne porte l'identifiant « ${identifiant} ».\n\nIl s'écrit en `
        + "minuscules, sans accent, avec un point au milieu. Essayez dans l'autre "
        + "sens : si prenom.nom ne passe pas, tentez nom.prenom — l'identifiant "
        + "reprend l'ordre dans lequel le nom a été saisi à la création du compte. "
        + "Vérifiez aussi qu'aucun espace ne s'est glissé au début ou à la fin.", "erreur");
      return;
    }

    const { error } = await avecDelai(
      sb.auth.signInWithPassword({ email, password: mdp }), 25
    );
    if (error) throw error;
    await demarrer();
  } catch (err) {
    let texte = messageErreur(err);
    if (/Invalid login credentials/i.test((err && err.message) || "")) {
      texte = "Mot de passe incorrect.\n\nL'identifiant, lui, est reconnu. Appuyez sur "
            + "l'œil à droite du champ pour relire ce que vous avez saisi : sur téléphone, "
            + "le remplissage automatique propose souvent un ancien mot de passe.";
    }
    montrerMessageAuth(texte, "erreur");
  } finally {
    btn.disabled = false;
    btn.textContent = "Se connecter →";
  }
});

$("#btn-logout").onclick = async () => {
  if (S.examEnCours && !confirm("Un examen est en cours. Quitter maintenant l'abandonnera. Continuer ?")) return;
  await sb.auth.signOut();
  location.reload();
};

/* ---------------- première installation ---------------- */
async function verifierAmorcage() {
  const { data: vide } = await sb.rpc("plateforme_vide");
  const amo = $("#amorcage");
  const vraiment = vide === true;
  amo.hidden = !vraiment;
  $(".gate-tabs").hidden = vraiment;
  $("#form-auth").hidden = vraiment;
  $("#gate-note").hidden = vraiment;
  if (vraiment) $("#rapide").hidden = true;
  return vraiment;
}

let identAmoTouche = false;
$("#amo-id").oninput = () => { identAmoTouche = true; };
$("#amo-nom").oninput = () => {
  if (!identAmoTouche) $("#amo-id").value = identifiantDepuis($("#amo-nom").value);
};

$("#btn-amorcage").onclick = async () => {
  const btn = $("#btn-amorcage");
  const msg = $("#amo-msg");
  const nom = $("#amo-nom").value.trim();
  const identifiant = identifiantDepuis($("#amo-id").value || nom);
  const mdp = $("#amo-mdp").value;
  const afficher = (t) => { msg.textContent = t; msg.dataset.kind = "erreur"; msg.hidden = false; };
  msg.hidden = true;

  if (!nom) return afficher("Indiquez votre nom et prénom.");
  if (!identifiant) return afficher("Identifiant invalide.");
  if (mdp.length < 6) return afficher("Le mot de passe doit faire au moins 6 caractères.");

  btn.disabled = true;
  btn.textContent = "Un instant…";
  try {
    const email = identifiant + "@" + DOMAINE;
    const { error: e1 } = await sb.rpc("declarer_compte", {
      p_email: email, p_identifiant: identifiant, p_nom: nom,
      p_role: "formateur", p_classe: null,
    });
    if (e1) throw e1;
    const { error: e2 } = await avecDelai(sb.auth.signUp({ email, password: mdp }), 25);
    if (e2) throw e2;
    await demarrer();
  } catch (err) {
    afficher(messageErreur(err));
  } finally {
    btn.disabled = false;
    btn.textContent = "Créer le compte formateur";
  }
};

/* ------------------------------------------------------------------ */
/* 7. Chargement des données                                            */
/* ------------------------------------------------------------------ */
async function chargerTout() {
  const [classes, rubriques, profils, cours, exercices, examens, rendus, tentatives] = await Promise.all([
    sb.from("classes").select("code,libelle,rang").order("rang"),
    sb.from("rubriques").select("code,libelle,rang").order("rang"),
    sb.from("profils").select("id,nom,role,identifiant,classe,cree_le").order("nom"),
    sb.from("cours").select("*").order("rang").order("cree_le"),
    sb.from("exercices").select(COLS_EXO).order("rang").order("cree_le"),
    sb.from("examens").select(COLS_EXAM).order("cree_le"),
    sb.from("rendus").select("*").order("maj_le", { ascending: false }),
    sb.from("tentatives").select("*").order("demarre_le", { ascending: false }),
  ]);
  const ko = [classes, rubriques, profils, cours, exercices, examens, rendus, tentatives].find((r) => r.error);
  if (ko) throw ko.error;

  S.classes = classes.data || [];
  S.rubriques = rubriques.data || [];
  S.profils = profils.data || [];
  S.cours = cours.data || [];
  S.exercices = exercices.data || [];
  S.examens = examens.data || [];
  S.rendus = rendus.data || [];
  S.tentatives = tentatives.data || [];
}

async function rafraichir() {
  await chargerTout();
  dessinerNavRubriques();
  dessinerOnglet();
}

/* ------------------------------------------------------------------ */
/* 8. Navigation et filtres de classe                                   */
/* ------------------------------------------------------------------ */
/* Un onglet de rubrique s'écrit « rub:CODE » et réutilise le panneau des cours. */
const estOngletRubrique = (o) => typeof o === "string" && o.startsWith("rub:");
const codeRubrique = (o) => (estOngletRubrique(o) ? o.slice(4) : null);
const libelleRubrique = (code) => {
  const r = S.rubriques.find((x) => x.code === code);
  return r ? r.libelle : "Documentation";
};

function allerA(onglet) {
  S.onglet = onglet;
  S.rubrique = codeRubrique(onglet);
  const panneau = estOngletRubrique(onglet) ? "cours" : onglet;
  $$("#nav button").forEach((b) => { b.dataset.active = String(b.dataset.tab === onglet); });
  $$("section.panel").forEach((p) => { p.dataset.current = String(p.dataset.panel === panneau); });
  dessinerOnglet();
  $(".content").scrollTo?.({ top: 0 });
  window.scrollTo({ top: 0 });
}

/* ---- bandeau de gauche : déplier / replier sur téléphone ----
   Réduit à 66 px, il ne montre que des icônes et des initiales. Le
   bouton ☰ l'ouvre le temps de lire les intitulés, puis il se referme
   dès qu'on a choisi : on ne laisse pas un menu manger l'écran. */
/* Deux boutons distincts, et non un seul qui changerait de sens :
   ☰ vit dans la barre du haut et ouvre, ✕ vit dans le menu lui-même
   et ferme. Le menu couvrant tout l'écran, il recouvrirait un bouton
   resté dans la barre. */
function etatRail(ouvert) {
  $("#rail").classList.toggle("ouvert", ouvert);
  $("#voile").hidden = !ouvert;
  $("#btn-menu").setAttribute("aria-expanded", ouvert ? "true" : "false");
}
function replierRail() { etatRail(false); }
function ouvrirRail() { etatRail(true); }
$("#btn-menu").onclick = ouvrirRail;
$("#btn-fermer-menu").onclick = replierRail;
$("#voile").onclick = replierRail;
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") replierRail();
});

$("#nav").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-tab]");
  if (b) { allerA(b.dataset.tab); replierRail(); }
});

function dessinerFiltre(nom) {
  const host = $(`.filtre-classe[data-filtre="${nom}"]`);
  if (!host) return;
  host.innerHTML = "";
  const etiquette = document.createElement("span");
  etiquette.className = "hint";
  etiquette.textContent = "Classe :";
  host.append(etiquette);
  [{ code: "*", libelle: "Toutes" }].concat(S.classes).forEach((c) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "fc";
    b.textContent = c.libelle;
    b.dataset.on = String(S.filtres[nom] === c.code);
    b.onclick = () => { S.filtres[nom] = c.code; dessinerOnglet(); };
    host.append(b);
  });
}

/** un contenu passe-t-il le filtre courant ? */
function passeFiltre(nom, classesDuContenu) {
  const f = S.filtres[nom];
  if (f === "*") return true;
  return (classesDuContenu || []).includes(f);
}

function dessinerOnglet() {
  switch (S.onglet) {
    case "accueil": dessinerAccueil(); break;
    case "classes": dessinerClasses(); break;
    case "rubriques": dessinerRubriques(); break;
    case "exercices": dessinerFiltre("exercices"); dessinerExercices(); break;
    case "mestravaux": dessinerMesTravaux(); break;
    case "examens": dessinerFiltre("examens"); dessinerExamens(); break;
    case "mesresultats": dessinerMesResultats(); break;
    case "travaux": dessinerFiltre("travaux"); dessinerTravauxRecus(); break;
    case "eleves": dessinerFiltre("eleves"); dessinerEleves(); break;
    default:
      if (estOngletRubrique(S.onglet)) { dessinerFiltre("cours"); dessinerCours(); }
  }
}

/**
 * Initiales d'une rubrique : sur téléphone la barre latérale se réduit à
 * des icônes, et neuf fois le même livre ne distingue rien.
 */
function sigleRubrique(libelle) {
  const outils = ["des", "les", "aux", "sur", "pour", "avec", "dans", "et", "de", "du", "la", "le"];
  const mots = String(libelle || "").split(/[^A-Za-zÀ-ÿ0-9]+/).filter(Boolean)
    .filter((m) => !outils.includes(m.toLowerCase()))
    .filter((m) => m.length > 2 || m === m.toUpperCase());
  if (mots.length >= 2) return (mots[0][0] + mots[1][0]).toUpperCase();
  const seul = mots[0] || libelle || "?";
  return seul.slice(0, 2).toUpperCase();
}

/** Les onglets de la partie « Documentation », reconstruits à chaque chargement. */
/* ------------------------------------------------------------------ */
/* Icônes dessinées au trait.
   Neuf rubriques portant le même émoji 📘 étaient indiscernables, et
   les émojis changent de dessin d'un téléphone à l'autre. Un trait
   régulier, qui prend la couleur du texte, vaut mieux. */
const TRAITS = {
  dossier: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  fleche:  '<path d="M9 6l6 6-6 6"/>',
  doc:     '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
};
function icone(nom, taille) {
  const t = taille || 18;
  return `<svg class="ic" width="${t}" height="${t}" viewBox="0 0 24 24" fill="none"`
       + ` stroke="currentColor" stroke-width="2" stroke-linecap="round"`
       + ` stroke-linejoin="round" aria-hidden="true">${TRAITS[nom]}</svg>`;
}

/** Les supports d'une rubrique, tels que cet utilisateur peut les voir. */
function supportsDe(code) {
  // même ordre que dans l'écran de la rubrique : le menu et la page
  // ne doivent pas se contredire
  return S.cours
    .filter((c) => (c.rubrique || null) === code && (estFormateur() || c.publie))
    .slice()
    .sort(TRIS[triCours()].trier);
}

/* Les dossiers ouverts dans le menu. On s'en souvient d'un écran à
   l'autre : refermer le dossier qu'on vient de parcourir à chaque
   navigation serait pénible. */
const DEPLIES = new Set();

function dessinerNavRubriques() {
  const hote = $("#nav-rubriques");
  if (!hote) return;
  hote.innerHTML = "";
  S.rubriques.forEach((r) => {
    const onglet = "rub:" + r.code;
    const courant = S.onglet === onglet;
    const supports = supportsDe(r.code);
    const ouvert = DEPLIES.has(r.code);

    const bloc = document.createElement("div");
    bloc.className = "dossier";
    bloc.dataset.ouvert = String(ouvert);

    // la ligne du dossier : son nom ouvre la rubrique, le chevron déplie
    const tete = document.createElement("div");
    tete.className = "dossier-tete";
    tete.dataset.active = String(courant);

    const ouvrir = document.createElement("button");
    ouvrir.type = "button";
    ouvrir.className = "dossier-nom";
    ouvrir.dataset.tab = onglet;
    ouvrir.innerHTML = icone("dossier", 17)
      + `<span class="sigle" aria-hidden="true"></span><span class="label"></span>`;
    ouvrir.querySelector(".sigle").textContent = sigleRubrique(r.libelle);
    ouvrir.querySelector(".label").textContent = r.libelle;
    ouvrir.title = r.libelle;

    const compte = document.createElement("span");
    compte.className = "dossier-compte";
    compte.textContent = supports.length;

    const bascule = document.createElement("button");
    bascule.type = "button";
    bascule.className = "dossier-bascule";
    bascule.setAttribute("aria-expanded", ouvert ? "true" : "false");
    bascule.setAttribute("aria-label",
      (ouvert ? "Replier " : "Déplier ") + r.libelle);
    bascule.innerHTML = icone(ouvert ? "chevron" : "fleche", 15);
    bascule.onclick = (e) => {
      e.stopPropagation();
      if (DEPLIES.has(r.code)) DEPLIES.delete(r.code); else DEPLIES.add(r.code);
      dessinerNavRubriques();
    };

    tete.append(ouvrir, compte, bascule);
    bloc.append(tete);

    if (ouvert) {
      const liste = document.createElement("div");
      liste.className = "dossier-liste";
      if (!supports.length) {
        const v = document.createElement("p");
        v.className = "dossier-vide";
        v.textContent = "Aucun support pour l'instant.";
        liste.append(v);
      }
      supports.forEach((c) => {
        const l = document.createElement("button");
        l.type = "button";
        l.className = "dossier-support";
        l.textContent = c.titre;
        l.title = c.titre;
        // on ouvre la rubrique PUIS on amène le support sous les yeux
        l.onclick = () => { allerA(onglet); montrerCours(c.id); replierRail(); };
        liste.append(l);
      });
      bloc.append(liste);
    }

    hote.append(bloc);
  });
}

/** Amène une fiche de cours sous les yeux et la signale brièvement. */
function montrerCours(id) {
  requestAnimationFrame(() => {
    const carte = document.querySelector(`#liste-cours .carte[data-cours="${id}"]`);
    if (!carte) return;
    carte.scrollIntoView({ block: "center",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto" : "smooth" });
    carte.dataset.vise = "true";
    setTimeout(() => { delete carte.dataset.vise; }, 1600);
  });
}

/* ------------------------------------------------------------------ */
/* 9. Accueil                                                           */
/* ------------------------------------------------------------------ */
function statCard(num, label) {
  return `<div class="stat-card"><div class="stat-num">${esc(num)}</div><div class="stat-label">${esc(label)}</div></div>`;
}

function pastillesClasses(codes) {
  const tous = codesClasses();
  const liste = codes || [];
  if (tous.length && liste.length === tous.length) {
    return `<span class="chip tag">toutes les classes</span>`;
  }
  return liste.map((c) => `<span class="chip acc">${esc(libelleClasse(c))}</span>`).join("");
}

function dessinerAccueil() {
  $("#bonjour-titre").textContent = "Bonjour " + (prenomDe(S.profil.nom) || S.profil.identifiant) + " 👋";
  $("#bonjour-sous").textContent = estFormateur()
    ? "Espace formateur · Électricité domotique"
    : "Espace apprenant · Classe " + (maClasse() ? libelleClasse(maClasse()) : "non attribuée");

  const stats = $("#accueil-stats");
  const listes = $("#accueil-listes");

  if (estFormateur()) {
    const rendus = S.rendus.filter((r) => r.statut === "rendu");
    const copies = S.tentatives.filter((t) => t.termine_le && (t.fichiers || []).length);
    const aCorriger = rendus.filter((r) => !r.note && !r.commentaire)
      .concat(copies.filter((t) => !t.note && !t.commentaire));
    const apprenants = S.profils.filter((p) => p.role === "apprenant");
    stats.innerHTML =
      statCard(apprenants.length, "apprenants inscrits") +
      statCard(S.cours.filter((c) => c.publie).length, "cours publiés") +
      statCard(aCorriger.length, "travaux à corriger");

    let html = "";
    if (!S.profils.filter((p) => p.role === "apprenant").length) {
      html += `<div class="empty">Aucun apprenant pour l'instant. Rendez-vous dans l'onglet « Élèves » pour créer les comptes.</div>`;
    }
    html += `<div class="section-title">Activité récente</div>`;
    if (!rendus.length) {
      html += `<div class="empty">📭<br>Aucun rendu récent.</div>`;
    } else {
      html += `<div class="todo-list">`;
      rendus.slice(0, 8).forEach((r) => {
        const exo = S.exercices.find((e) => e.id === r.exercice_id);
        const corrige = r.note || r.commentaire;
        html += `<div class="todo-row">
          <div><div class="kind">${esc(nomDe(r.apprenant_id))} · ${esc(libelleClasse(classeDe(r.apprenant_id)))}</div>
          <div class="titre">${esc(exo ? exo.titre : "travail supprimé")}</div></div>
          <span class="pill ${corrige ? "ok" : "acc"}">${corrige ? "corrigé" : "à corriger"}</span></div>`;
      });
      html += `</div>`;
    }
    listes.innerHTML = html;
    return;
  }

  // ---- apprenant ----
  const mesRendus = S.rendus.filter((r) => r.apprenant_id === S.user.id);
  const rendus = mesRendus.filter((r) => r.statut === "rendu");
  const exosPublies = S.exercices.filter((e) => e.publie);
  const aFaire = exosPublies.filter((e) => !rendus.some((r) => r.exercice_id === e.id));
  const retours = mesRendus.filter((r) => r.note || r.commentaire);

  stats.innerHTML =
    statCard(aFaire.length, "travaux à faire") +
    statCard(rendus.length, "travaux rendus") +
    statCard(retours.length, "retours du formateur");

  let html = "";
  if (!S.cours.length && !exosPublies.length) {
    html += `<div class="empty">Aucun contenu n'a encore été publié pour votre classe.</div>`;
  }
  if (aFaire.length) {
    html += `<div class="section-title">À faire</div><div class="todo-list">`;
    aFaire.slice(0, 8).forEach((e) => {
      html += `<div class="todo-row">
        <div><div class="kind">travail à rendre</div><div class="titre">${esc(e.titre)}</div></div>
        <span class="pill neutre">à rendre</span></div>`;
    });
    html += `</div>`;
  }
  const examensOuverts = S.examens.filter(
    (x) => x.publie && !S.tentatives.some((t) => t.examen_id === x.id && t.apprenant_id === S.user.id && t.termine_le)
  );
  if (examensOuverts.length) {
    html += `<div class="section-title">Examens ouverts</div><div class="todo-list">`;
    examensOuverts.forEach((x) => {
      html += `<div class="todo-row">
        <div><div class="kind">examen · ${esc(x.duree_minutes)} min</div><div class="titre">${esc(x.titre)}</div></div>
        <span class="pill warn">1 tentative</span></div>`;
    });
    html += `</div>`;
  }
  if (retours.length) {
    html += `<div class="section-title">Derniers retours</div><div class="todo-list">`;
    retours.slice(0, 5).forEach((r) => {
      const exo = S.exercices.find((e) => e.id === r.exercice_id);
      html += `<div class="todo-row">
        <div><div class="kind">${esc(exo ? exo.titre : "travail à rendre")}</div>
        <div class="titre">${esc(r.note || "commentaire du formateur")}</div></div>
        <span class="pill ok">corrigé</span></div>`;
    });
    html += `</div>`;
  }
  listes.innerHTML = html;
}

/* ------------------------------------------------------------------ */
/* 9 bis. Classes — le formateur les crée et les nomme                  */
/* ------------------------------------------------------------------ */
function dessinerClasses() {
  const zone = $("#bloc-classes");
  if (!S.classes.length) {
    zone.innerHTML = `<div class="empty">Aucune classe pour l'instant. Cliquez sur « + Nouvelle classe » pour commencer.</div>`;
    return;
  }

  let html = `<div class="suivi-wrap"><table class="suivi"><thead><tr>
    <th></th><th>Classe</th><th>Apprenants</th><th>Cours</th><th>Travaux</th><th>Examens</th><th></th>
    </tr></thead><tbody>`;
  S.classes.forEach((c, i) => {
    const nbEleves = S.profils.filter((p) => p.classe === c.code).length;
    const nbCours = S.cours.filter((x) => (x.classes || []).includes(c.code)).length;
    const nbExos = S.exercices.filter((x) => (x.classes || []).includes(c.code)).length;
    const nbExams = S.examens.filter((x) => (x.classes || []).includes(c.code)).length;
    html += `<tr>
      <td><div class="row" style="gap:3px">
        <button class="btn btn-ghost btn-sm" data-monter="${esc(c.code)}" ${i === 0 ? "disabled" : ""} title="Monter">↑</button>
        <button class="btn btn-ghost btn-sm" data-descendre="${esc(c.code)}" ${i === S.classes.length - 1 ? "disabled" : ""} title="Descendre">↓</button>
      </div></td>
      <td><strong>${esc(c.libelle)}</strong></td>
      <td class="mono">${nbEleves}</td><td class="mono">${nbCours}</td>
      <td class="mono">${nbExos}</td><td class="mono">${nbExams}</td>
      <td><div class="row wrap" style="gap:6px">
        <button class="btn btn-ghost btn-sm" data-renommer="${esc(c.code)}">Renommer</button>
        <button class="btn btn-danger btn-sm" data-suppr-classe="${esc(c.code)}">Supprimer</button>
      </div></td></tr>`;
  });
  zone.innerHTML = html + `</tbody></table></div>
    <p class="hint" style="margin-top:10px">Renommer une classe ne change rien pour les apprenants qui y sont rattachés :
    le lien est conservé. Une classe ne peut être supprimée que si plus personne n'y est inscrit.</p>`;

  const agir = async (rpc, params, ok) => {
    const { error } = await sb.rpc(rpc, params);
    if (error) return toast(messageErreur(error), "erreur");
    if (ok) toast(ok);
    await rafraichir();
  };

  $$("button[data-monter]", zone).forEach((b) => {
    b.onclick = () => agir("deplacer_classe", { p_code: b.dataset.monter, p_sens: -1 });
  });
  $$("button[data-descendre]", zone).forEach((b) => {
    b.onclick = () => agir("deplacer_classe", { p_code: b.dataset.descendre, p_sens: 1 });
  });
  $$("button[data-renommer]", zone).forEach((b) => {
    b.onclick = () => {
      const c = S.classes.find((x) => x.code === b.dataset.renommer);
      formulaireClasse(c);
    };
  });
  $$("button[data-suppr-classe]", zone).forEach((b) => {
    b.onclick = async () => {
      const c = S.classes.find((x) => x.code === b.dataset.supprClasse);
      if (!confirm(
        `Supprimer la classe « ${c.libelle} » ?\n\n` +
        `Les cours, travaux et examens qui lui étaient destinés ne sont pas supprimés : ` +
        `ils cessent simplement de la concerner.`
      )) return;
      await agir("supprimer_classe", { p_code: c.code }, "Classe supprimée.");
    };
  });
}

function formulaireClasse(classe) {
  const c = classe || null;
  const corps = document.createElement("div");
  corps.className = "form-vertical";
  const fNom = champ({
    label: "Nom de la classe", value: c ? c.libelle : "",
    placeholder: "TEBCC 2e année",
    hint: "C'est ce nom que verront les apprenants. Vous pourrez le changer à tout moment.",
  });
  corps.append(fNom);

  ouvrirModale({
    titre: c ? "Renommer la classe" : "Nouvelle classe",
    okLabel: c ? "Enregistrer" : "Créer la classe",
    corps,
    onOk: async () => {
      const nom = fNom.ctrl.value.trim();
      if (!nom) { toast("Donnez un nom à la classe.", "erreur"); return false; }
      const { error } = c
        ? await sb.rpc("renommer_classe", { p_code: c.code, p_libelle: nom })
        : await sb.rpc("creer_classe", { p_libelle: nom });
      if (error) throw error;
      toast(c ? "Classe renommée." : "Classe créée.");
      await rafraichir();
    },
  });
}

$("#btn-nouvelle-classe").onclick = () => formulaireClasse(null);

/* ------------------------------------------------------------------ */
/* 9 ter. Rubriques — les onglets de la Documentation                    */
/* ------------------------------------------------------------------ */
function dessinerRubriques() {
  const zone = $("#bloc-rubriques");
  if (!S.rubriques.length) {
    zone.innerHTML = `<div class="empty">Aucune rubrique. Cliquez sur « + Nouvelle rubrique » pour commencer.</div>`;
    return;
  }

  let html = `<div class="suivi-wrap"><table class="suivi"><thead><tr>
    <th></th><th>Rubrique</th><th>Supports</th><th></th>
    </tr></thead><tbody>`;
  S.rubriques.forEach((r, i) => {
    const nb = S.cours.filter((c) => c.rubrique === r.code).length;
    html += `<tr>
      <td><div class="row" style="gap:3px">
        <button class="btn btn-ghost btn-sm" data-monter="${esc(r.code)}" ${i === 0 ? "disabled" : ""} title="Monter">↑</button>
        <button class="btn btn-ghost btn-sm" data-descendre="${esc(r.code)}" ${i === S.rubriques.length - 1 ? "disabled" : ""} title="Descendre">↓</button>
      </div></td>
      <td><strong>${esc(r.libelle)}</strong></td>
      <td class="mono">${nb}</td>
      <td><div class="row wrap" style="gap:6px">
        <button class="btn btn-ghost btn-sm" data-voir="${esc(r.code)}">Ouvrir</button>
        <button class="btn btn-ghost btn-sm" data-renommer="${esc(r.code)}">Renommer</button>
        <button class="btn btn-danger btn-sm" data-suppr-rub="${esc(r.code)}">Supprimer</button>
      </div></td></tr>`;
  });
  zone.innerHTML = html + `</tbody></table></div>
    <p class="hint" style="margin-top:10px">L'ordre de ce tableau est celui du menu de gauche.
    Renommer une rubrique ne déplace aucun support. Une rubrique ne peut être supprimée que
    si elle est vide : videz-la d'abord en déplaçant ses supports depuis leur fiche.</p>`;

  const agir = async (rpc, params, ok) => {
    const { error } = await sb.rpc(rpc, params);
    if (error) return toast(messageErreur(error), "erreur");
    if (ok) toast(ok);
    await rafraichir();
    dessinerNavRubriques();
  };

  $$("button[data-monter]", zone).forEach((b) => {
    b.onclick = () => agir("deplacer_rubrique", { p_code: b.dataset.monter, p_sens: -1 });
  });
  $$("button[data-descendre]", zone).forEach((b) => {
    b.onclick = () => agir("deplacer_rubrique", { p_code: b.dataset.descendre, p_sens: 1 });
  });
  $$("button[data-voir]", zone).forEach((b) => {
    b.onclick = () => allerA("rub:" + b.dataset.voir);
  });
  $$("button[data-renommer]", zone).forEach((b) => {
    b.onclick = () => formulaireRubrique(S.rubriques.find((x) => x.code === b.dataset.renommer));
  });
  $$("button[data-suppr-rub]", zone).forEach((b) => {
    b.onclick = async () => {
      const r = S.rubriques.find((x) => x.code === b.dataset.supprRub);
      if (!confirm(`Supprimer la rubrique « ${r.libelle} » ?\n\n` +
        `Son onglet disparaît du menu. Les supports qu'elle contiendrait ne sont pas ` +
        `supprimés : l'opération est simplement refusée tant qu'il en reste.`)) return;
      await agir("supprimer_rubrique", { p_code: r.code }, "Rubrique supprimée.");
    };
  });
}

function formulaireRubrique(rubrique) {
  const r = rubrique || null;
  const corps = document.createElement("div");
  corps.className = "form-vertical";
  const fNom = champ({
    label: "Nom de la rubrique", value: r ? r.libelle : "",
    placeholder: "Fiches techniques",
    hint: "C'est le nom de l'onglet, tel que le verront les apprenants.",
  });
  corps.append(fNom);

  ouvrirModale({
    titre: r ? "Renommer la rubrique" : "Nouvelle rubrique",
    okLabel: r ? "Enregistrer" : "Créer la rubrique",
    corps,
    onOk: async () => {
      const nom = fNom.ctrl.value.trim();
      if (!nom) { toast("Donnez un nom à la rubrique.", "erreur"); return false; }
      const { error } = r
        ? await sb.rpc("renommer_rubrique", { p_code: r.code, p_libelle: nom })
        : await sb.rpc("creer_rubrique", { p_libelle: nom });
      if (error) throw error;
      toast(r ? "Rubrique renommée." : "Rubrique créée.");
      await rafraichir();
      dessinerNavRubriques();
    },
  });
}

$("#btn-nouvelle-rubrique").onclick = () => formulaireRubrique(null);

/* ------------------------------------------------------------------ */
/* 10. Cours                                                            */
/* ------------------------------------------------------------------ */
/* --- tri de la liste des cours --- */
const CLE_TRI = "disjoncter-tri-cours";
const TRIS = {
  alpha: {
    libelle: "A → Z",
    aide: "Par ordre alphabétique du titre",
    // « Chapitre 2 » passe avant « Chapitre 10 », et les accents ne
    // renvoient pas un cours en fin de liste.
    trier: (a, b) => (a.titre || "").localeCompare(b.titre || "", "fr",
      { sensitivity: "base", numeric: true }),
  },
  manuel: {
    libelle: "Mon ordre",
    libelleEleve: "Ordre du formateur",
    aide: "Dans l'ordre fixé par le formateur",
    // le rang est enregistré dans la base : l'ordre est donc le même
    // pour tout le monde, quel que soit l'appareil
    trier: (a, b) => (a.rang || 0) - (b.rang || 0)
      || new Date(a.cree_le || 0) - new Date(b.cree_le || 0),
  },
};

function triCours() {
  try {
    const t = localStorage.getItem(CLE_TRI);
    if (TRIS[t]) return t;
  } catch (e) {}
  return "alpha";           // l'ordre alphabétique est le comportement par défaut
}

function dessinerTriCours() {
  const zone = $("#tri-cours");
  if (!zone) return;
  zone.innerHTML = "";
  const icone = document.createElement("span");
  icone.className = "tri-icone";
  icone.textContent = "⇅";
  icone.setAttribute("aria-hidden", "true");
  const etiquette = document.createElement("span");
  etiquette.className = "hint";
  etiquette.textContent = "Tri :";
  zone.append(icone, etiquette);

  const actuel = triCours();
  Object.keys(TRIS).forEach((cle) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "fc";
    b.textContent = estFormateur()
      ? TRIS[cle].libelle
      : (TRIS[cle].libelleEleve || TRIS[cle].libelle);
    b.title = TRIS[cle].aide;
    b.dataset.on = String(cle === actuel);
    b.setAttribute("aria-pressed", String(cle === actuel));
    b.onclick = () => {
      try { localStorage.setItem(CLE_TRI, cle); } catch (e) {}
      dessinerCours();
    };
    zone.append(b);
  });
}

/**
 * Monter ou descendre un cours dans « Mon ordre ».
 * Les rangs sont renumérotés de 10 en 10 : cela répare d'un coup les
 * cours créés avant cette version, tous restés au rang 0.
 */
async function deplacerCours(cours, sens) {
  const tous = S.cours.filter((c) => c.rubrique === cours.rubrique)
    .sort(TRIS.manuel.trier);
  const rangs = new Map();
  tous.forEach((c, i) => rangs.set(c.id, (i + 1) * 10));

  const visibles = tous.filter((c) => passeFiltre("cours", c.classes));
  const i = visibles.findIndex((c) => c.id === cours.id);
  const voisin = visibles[i + sens];
  if (!voisin) return;

  const provisoire = rangs.get(cours.id);
  rangs.set(cours.id, rangs.get(voisin.id));
  rangs.set(voisin.id, provisoire);

  const aEcrire = tous.filter((c) => c.rang !== rangs.get(c.id));
  const retours = await Promise.all(aEcrire.map((c) =>
    sb.from("cours").update({ rang: rangs.get(c.id) }).eq("id", c.id)));
  const ko = retours.find((r) => r.error);
  if (ko) return toast(messageErreur(ko.error), "erreur");
  await rafraichir();
}

function dessinerCours() {
  const zone = $("#liste-cours");
  zone.innerHTML = "";

  const rub = S.rubrique;
  $("#titre-rubrique").textContent = libelleRubrique(rub);
  $("#sous-titre-rubrique").textContent = estFormateur()
    ? "Les supports de cette rubrique. Ils fonctionnent comme partout ailleurs : documents joints, sous-parties, choix des classes."
    : "Les supports mis à disposition par le formateur.";
  $("#btn-nouveau-cours").textContent = "+ Nouveau support";

  dessinerTriCours();

  const visibles = S.cours
    .filter((c) => c.rubrique === rub)
    .filter((c) => !estFormateur() || passeFiltre("cours", c.classes))
    .sort(TRIS[triCours()].trier);

  if (!visibles.length) {
    zone.innerHTML = `<div class="empty">${estFormateur()
      ? "Rien dans cette rubrique pour l'instant."
      : "Rien n'a encore été publié dans cette rubrique pour votre classe."}</div>`;
    return;
  }
  const manuel = estFormateur() && triCours() === "manuel";
  visibles.forEach((c, i) => zone.append(carteCours(c, manuel ? {
    numero: i + 1, total: visibles.length,
    premier: i === 0, dernier: i === visibles.length - 1,
  } : null)));
}

/** Les sujets qui composent un cours, affichés sous sa fiche. */
function listeSections(sections) {
  const wrap = document.createElement("div");
  wrap.className = "sections";
  (sections || []).forEach((sc, i) => {
    const b = document.createElement("div");
    b.className = "section-cours";
    const t = document.createElement("div");
    t.className = "section-titre";
    t.textContent = (i + 1) + ". " + (sc.titre || "Sans titre");
    b.append(t);
    if (sc.texte) {
      const p = document.createElement("p");
      p.className = "desc";
      p.textContent = sc.texte;
      b.append(p);
    }
    if ((sc.documents || []).length) b.append(listeDocuments(sc.documents, null));
    wrap.append(b);
  });
  return wrap;
}

/**
 * Éditeur des sous-parties d'un cours.
 * lire() renvoie [{ titre, texte, lecture }] — les fichiers ne partent
 * qu'une fois le cours enregistré, quand son identifiant est connu.
 */
function editeurSections(sections) {
  const wrap = document.createElement("div");
  wrap.className = "field";
  wrap.innerHTML = `<label>Sous-parties du cours</label>`;

  const liste = document.createElement("div");
  liste.className = "sedit";

  const modele = (sections || []).map((x) => ({
    titre: x.titre || "", texte: x.texte || "", documents: (x.documents || []).slice(),
  }));

  function preparer(it) {
    it.fTitre = champ({ label: "Titre", value: it.titre, placeholder: "Le risque électrique" });
    it.fTexte = champ({ label: "Texte", type: "textarea", value: it.texte });
    it.fFichiers = zoneFichiers(it.documents, { label: "Documents de cette sous-partie" });
  }
  modele.forEach(preparer);

  function dessiner() {
    liste.innerHTML = "";
    if (!modele.length) {
      const v = document.createElement("p");
      v.className = "hint";
      v.textContent = "Aucune sous-partie : le cours reste d'un seul tenant.";
      liste.append(v);
    }
    modele.forEach((it, i) => {
      const bloc = document.createElement("div");
      bloc.className = "sedit-item";
      const tete = document.createElement("div");
      tete.className = "sedit-tete";
      const num = document.createElement("span");
      num.className = "sedit-num";
      num.textContent = "Sous-partie " + (i + 1);
      const outils = document.createElement("div");
      outils.className = "row";
      outils.style.marginLeft = "auto";
      outils.style.gap = "4px";
      const b = (txt, titre, fn, classe) => {
        const x = document.createElement("button");
        x.type = "button";
        x.className = "btn " + (classe || "btn-ghost") + " btn-sm";
        x.textContent = txt;
        x.title = titre;
        x.onclick = fn;
        return x;
      };
      const monter = b("↑", "Monter", () => {
        modele.splice(i - 1, 0, modele.splice(i, 1)[0]); dessiner();
      });
      const descendre = b("↓", "Descendre", () => {
        modele.splice(i + 1, 0, modele.splice(i, 1)[0]); dessiner();
      });
      if (i === 0) monter.disabled = true;
      if (i === modele.length - 1) descendre.disabled = true;
      outils.append(monter, descendre, b("✕", "Retirer", () => {
        if (!confirm("Retirer cette sous-partie du cours ?")) return;
        modele.splice(i, 1); dessiner();
      }, "btn-danger"));
      tete.append(num, outils);
      bloc.append(tete, it.fTitre, it.fTexte, it.fFichiers);
      liste.append(bloc);
    });
  }

  const ajout = document.createElement("button");
  ajout.type = "button";
  ajout.className = "btn btn-ghost btn-sm";
  ajout.style.alignSelf = "flex-start";
  ajout.textContent = "+ Ajouter une sous-partie";
  ajout.onclick = () => {
    const it = { titre: "", texte: "", documents: [] };
    preparer(it);
    modele.push(it);
    dessiner();
  };

  const aide = document.createElement("p");
  aide.className = "hint";
  aide.textContent = "Un cours peut être composé de plusieurs sujets. Chaque sous-partie a "
    + "son propre texte et ses propres documents, et n'apparaît que dans ce cours.";

  dessiner();
  wrap.append(liste, ajout, aide);
  wrap.lire = () => modele
    .map((it) => ({
      titre: it.fTitre.ctrl.value.trim(),
      texte: it.fTexte.ctrl.value,
      lecture: it.fFichiers.lire(),
    }))
    .filter((x) => x.titre || x.texte.trim() || x.lecture.gardes.length || x.lecture.nouveaux.length);
  return wrap;
}

function carteCours(c, place) {
  const carte = document.createElement("div");
  carte.className = "carte";
  carte.dataset.cours = c.id;
  let html = `<div class="carte-head"><h3>${esc(c.titre)}</h3></div>`;
  if (c.resume) html += `<p class="desc">${esc(c.resume)}</p>`;
  if (c.contenu) html += `<p class="desc">${esc(c.contenu)}</p>`;
  if (c.lien) html += `<p><a href="${esc(c.lien)}" target="_blank" rel="noopener">Ouvrir le lien ↗</a></p>`;
  let chips = pastillesClasses(c.classes);
  if (!c.publie) chips += `<span class="chip warn">brouillon</span>`;
  chips += `<span class="chip tag">${esc(dateCourte(c.maj_le || c.cree_le))}</span>`;
  html += `<div class="chip-row">${chips}</div>`;
  carte.innerHTML = html;
  if ((c.documents || []).length) carte.append(listeDocuments(c.documents, "Documents"));
  if ((c.sections || []).length) carte.append(listeSections(c.sections));

  if (estFormateur()) {
    const actions = document.createElement("div");
    actions.className = "row wrap";
    const mod = document.createElement("button");
    mod.className = "btn btn-ghost btn-sm";
    mod.textContent = "Modifier";
    mod.onclick = () => formulaireCours(c);
    const sup = document.createElement("button");
    sup.className = "btn btn-danger btn-sm";
    sup.textContent = "Supprimer";
    sup.onclick = async () => {
      if (!confirm(`Supprimer le cours « ${c.titre} » ?`)) return;
      await retirerFichiers(cheminsDuCours(c));
      const { error } = await sb.from("cours").delete().eq("id", c.id);
      if (error) return toast(messageErreur(error), "erreur");
      toast("Cours supprimé.");
      await rafraichir();
    };
    actions.append(mod, sup);

    // les flèches n'ont de sens que dans « Mon ordre »
    if (place) {
      const fleche = (texte, titre, sens, inactive) => {
        const b = document.createElement("button");
        b.className = "btn btn-ghost btn-sm";
        b.textContent = texte;
        b.title = titre;
        b.disabled = inactive;
        b.onclick = () => deplacerCours(c, sens);
        return b;
      };
      const rang = document.createElement("span");
      rang.className = "hint";
      rang.style.marginLeft = "auto";
      rang.textContent = place.numero + " / " + place.total;
      actions.append(
        fleche("↑", "Monter ce cours", -1, place.premier),
        fleche("↓", "Descendre ce cours", 1, place.dernier),
        rang,
      );
    }
    carte.append(actions);
  }
  return carte;
}

/** Menu « dans quelle rubrique ranger ce support » */
function choixRubrique(code) {
  const wrap = document.createElement("div");
  wrap.className = "field";
  const id = "rb" + Math.random().toString(36).slice(2, 8);
  const sel = document.createElement("select");
  sel.className = "input";
  sel.id = id;
  S.rubriques.forEach((r) => {
    const o = document.createElement("option");
    o.value = r.code;
    o.textContent = r.libelle;
    if (r.code === code) o.selected = true;
    sel.append(o);
  });
  wrap.innerHTML = `<label for="${id}">Rubrique</label>`;
  wrap.append(sel);
  const h = document.createElement("p");
  h.className = "hint";
  h.textContent = "L'onglet dans lequel ce support apparaîtra. Vous pouvez le déplacer à tout moment.";
  wrap.append(h);
  wrap.ctrl = sel;
  return wrap;
}

function formulaireCours(cours) {
  const c = cours || {};
  const corps = document.createElement("div");
  corps.className = "form-vertical";
  const fTitre = champ({ label: "Titre du cours", value: c.titre || "", placeholder: "Le schéma unifilaire" });
  const fResume = champ({ label: "Résumé (facultatif)", type: "textarea", value: c.resume || "" });
  const fContenu = champ({ label: "Contenu", type: "textarea", value: c.contenu || "" });
  const fFichiers = zoneFichiers(c.documents);
  const fLien = champ({ label: "Lien externe (facultatif)", value: c.lien || "", placeholder: "https://…", hint: "Vidéo, site, dossier partagé… en complément des documents joints." });
  const fRubrique = choixRubrique(c.id ? c.rubrique : S.rubrique);
  const fSections = editeurSections(c.sections);
  const fClasses = choixClasses(c.id ? c.classes : codesClasses());
  const cPublie = caseACocher("Visible par les apprenants", c.id ? c.publie : true);
  corps.append(fTitre, fResume, fContenu, fFichiers, fLien, fSections, fRubrique, fClasses, cPublie);

  ouvrirModale({
    titre: c.id ? "Modifier le cours" : "Nouveau cours",
    corps,
    onOk: async () => {
      const classes = fClasses.lire();
      if (!classes.length) { toast("Cochez au moins une classe.", "erreur"); return false; }
      const lecture = fFichiers.lire();
      const lectureSections = fSections.lire();
      const aEnvoyer = lecture.nouveaux.length
        + lectureSections.reduce((n, sc) => n + sc.lecture.nouveaux.length, 0);
      if (aEnvoyer) toast("Envoi des documents…");

      const payload = {
        titre: fTitre.ctrl.value.trim() || "Nouveau cours",
        resume: fResume.ctrl.value, contenu: fContenu.ctrl.value,
        lien: fLien.ctrl.value.trim(), classes,
        rubrique: fRubrique.ctrl.value || S.rubrique,
        publie: cPublie.ctrl.checked, maj_le: new Date().toISOString(),
      };

      let id = c.id;
      if (id) {
        const { error } = await sb.from("cours").update(payload).eq("id", id);
        if (error) throw error;
      } else {
        const { data, error } = await sb.from("cours").insert(payload).select("id").single();
        if (error) throw error;
        id = data.id;
      }

      const documents = await finaliserFichiers("cours/" + id, lecture);
      const { error: e2 } = await sb.rpc("maj_documents", {
        p_type: "cours", p_id: id, p_documents: documents,
      });
      if (e2) throw e2;

      const sections = [];
      for (const sc of lectureSections) {
        sections.push({
          titre: sc.titre || "Sans titre",
          texte: sc.texte,
          documents: await finaliserFichiers("cours/" + id, sc.lecture),
        });
      }
      const { error: e3 } = await sb.from("cours").update({ sections }).eq("id", id);
      if (e3) throw e3;

      toast(c.id ? "Cours enregistré." : "Cours créé.");
      await rafraichir();
    },
  });
}

$("#btn-nouveau-cours").onclick = () => formulaireCours(null);

/* ------------------------------------------------------------------ */
/* 11. Exercices                                                        */
/* ------------------------------------------------------------------ */
const monRendu = (id) =>
  S.rendus.find((r) => r.exercice_id === id && r.apprenant_id === S.user.id) || null;

function dessinerExercices() {
  const zone = $("#liste-exercices");
  zone.innerHTML = "";
  const liste = estFormateur()
    ? S.exercices.filter((e) => passeFiltre("exercices", e.classes))
    : S.exercices.filter((e) => e.publie);
  if (!liste.length) {
    zone.innerHTML = `<div class="empty">${estFormateur()
      ? "Aucun travail pour cette sélection."
      : "Aucun travail n'a encore été publié pour votre classe."}</div>`;
    return;
  }
  liste.forEach((e) => zone.append(carteExercice(e)));
}

function carteExercice(exo) {
  const carte = document.createElement("div");
  carte.className = "carte";
  carte.innerHTML = `<div class="carte-head"><h3>${esc(exo.titre)}</h3></div>`;

  if (exo.consigne) {
    const d = document.createElement("p");
    d.className = "desc";
    d.textContent = exo.consigne;
    carte.append(d);
  }

  const chips = document.createElement("div");
  chips.className = "chip-row";
  let h = "";
  if (exo.attend_texte) h += `<span class="chip on">réponse écrite</span>`;
  if (exo.attend_lien) h += `<span class="chip on">fichier ou lien</span>`;
  const nbQ = (exo.questions || []).length;
  if (nbQ) h += `<span class="chip on">QCM · ${nbQ} question${nbQ > 1 ? "s" : ""}</span>`;
  if (estFormateur()) h += pastillesClasses(exo.classes);
  if (!exo.publie) h += `<span class="chip warn">brouillon</span>`;
  chips.innerHTML = h;
  carte.append(chips);

  // L'échéance, annoncée avant tout le reste : c'est ce qui conditionne
  // le dépôt, l'apprenant doit la voir sans avoir à chercher.
  if (exo.date_limite) {
    const reste = tempsRestant(exo.date_limite);
    const ech = document.createElement("p");
    ech.className = reste ? "echeance" : "echeance close";
    ech.textContent = reste
      ? `À rendre avant le ${dateLimiteLisible(exo.date_limite)} — ${reste}.`
      : `Date limite passée : ${dateLimiteLisible(exo.date_limite)}.`;
    carte.append(ech);
  }

  if ((exo.documents || []).length) {
    carte.append(listeDocuments(exo.documents, "Documents du travail"));
  }

  // Le lien fourni par le formateur (vidéo, site…), s'il y en a un.
  if (exo.lien) {
    const p = document.createElement("p");
    p.innerHTML = `<a href="${esc(exo.lien)}" target="_blank" rel="noopener">Ouvrir le lien ↗</a>`;
    carte.append(p);
  }

  if (estFormateur()) {
    const rendus = S.rendus.filter((r) => r.exercice_id === exo.id && r.statut === "rendu");
    const info = document.createElement("p");
    info.className = "hint";
    info.textContent = rendus.length
      ? `${rendus.length} rendu${rendus.length > 1 ? "s" : ""} — voir « Travaux reçus ».`
      : "Aucun rendu pour l'instant.";
    const actions = document.createElement("div");
    actions.className = "row wrap";
    const mod = document.createElement("button");
    mod.className = "btn btn-ghost btn-sm";
    mod.textContent = "Modifier";
    mod.onclick = () => formulaireExercice(exo);
    const sup = document.createElement("button");
    sup.className = "btn btn-danger btn-sm";
    sup.textContent = "Supprimer";
    sup.onclick = async () => {
      if (!confirm(`Supprimer « ${exo.titre} » et tous les rendus associés ?`)) return;
      // les fichiers partent avant la fiche : sinon ils resteraient dans
      // le stockage sans plus apparaître nulle part
      await retirerFichiers(
        (exo.documents || []).map((d) => d.chemin).concat(cheminsDesRendus(exo.id)));
      const { error } = await sb.rpc("supprimer_exercice", { p_id: exo.id });
      if (error) return toast(messageErreur(error), "erreur");
      toast("Travail supprimé.");
      await rafraichir();
    };
    actions.append(mod, sup);
    carte.append(info, actions);
    return carte;
  }

  // ---- apprenant ----
  const rendu = monRendu(exo.id);
  const dejaRendu = rendu && rendu.statut === "rendu";
  // Rendre n'est plus définitif : l'apprenant complète sa copie tant
  // que la date limite n'est pas passée et que le formateur ne l'a
  // pas corrigée. C'est ce qui permet d'envoyer plusieurs fichiers
  // en plusieurs fois, depuis un téléphone où l'on n'en joint qu'un.
  const corrige = !!(rendu && (rendu.note || rendu.commentaire));
  const depasse = limiteDepassee(exo);
  const ouvert = !corrige && !depasse;
  const reponses = Object.assign({}, (rendu && rendu.qcm_reponses) || {});

  const box = document.createElement("div");
  box.className = "rendu-box";
  box.dataset.mine = "true";

  const meta = document.createElement("div");
  meta.className = "rendu-meta";
  let etat = dejaRendu
    ? `<span class="pill ok">rendu</span><span class="hint">${esc(dateCourte(rendu.maj_le))}</span>`
    : rendu ? `<span class="pill neutre">brouillon enregistré</span>`
            : `<span class="pill neutre">non commencé</span>`;
  if (corrige) etat += `<span class="pill acc">corrigé</span>`;
  meta.innerHTML = etat;
  box.append(meta);

  // Pourquoi c'est fermé, si ça l'est — sinon l'apprenant croit à une panne.
  if (!ouvert) {
    const av = document.createElement("p");
    av.className = "hint";
    av.textContent = corrige
      ? "Ce travail a été corrigé par votre formateur : il n'est plus modifiable."
      : "La date limite est passée : ce travail n'est plus modifiable.";
    box.append(av);
  } else if (dejaRendu) {
    const av = document.createElement("p");
    av.className = "hint";
    av.textContent = exo.date_limite
      ? "Vous pouvez encore compléter votre rendu — ajouter un fichier, corriger votre réponse — jusqu'à la date limite."
      : "Vous pouvez encore compléter votre rendu : ajouter un fichier, corriger votre réponse.";
    box.append(av);
  }

  let fTexte = null, fLien = null, fFichiers = null;
  if (exo.attend_texte) {
    fTexte = champ({ label: "Votre réponse", type: "textarea", value: (rendu && rendu.texte) || "", placeholder: "Rédigez ici…" });
    if (!ouvert) { fTexte.ctrl.readOnly = true; fTexte.ctrl.style.opacity = "0.75"; }
    box.append(fTexte);
  }
  if (exo.attend_lien) {
    if (!ouvert) {
      if ((rendu && rendu.fichiers || []).length) box.append(listeDocuments(rendu.fichiers, "Vos fichiers"));
    } else {
      fFichiers = zoneFichiers(rendu ? rendu.fichiers : [], {
        label: "Vos fichiers",
        aide: "Vous pouvez en joindre plusieurs : photo du montage, schéma, PDF, document Word… jusqu'à 25 Mo par fichier.",
      });
      box.append(fFichiers);
    }
    fLien = champ({ label: "Ou un lien (facultatif)", value: (rendu && rendu.lien) || "", placeholder: "https://…" });
    if (!ouvert) { fLien.ctrl.readOnly = true; fLien.ctrl.style.opacity = "0.75"; }
    box.append(fLien);
  }
  if (nbQ) {
    box.append(rendreQcm(exo.questions, { mode: ouvert ? "repondre" : "figee", reponses }));
    if (rendu && rendu.total) {
      const sc = document.createElement("div");
      sc.className = "qcm-score";
      sc.textContent = `Score QCM : ${rendu.score} / ${rendu.total}`;
      box.append(sc);
    }
  }

  if (ouvert) {
    const actions = document.createElement("div");
    actions.className = "row wrap";
    const brouillon = document.createElement("button");
    brouillon.className = "btn btn-ghost btn-sm";
    brouillon.textContent = "Enregistrer le brouillon";
    // Une fois le travail rendu, « rendre » n'a plus de sens : ce que
    // l'apprenant fait alors, c'est compléter ce qu'il a déjà envoyé.
    if (dejaRendu) brouillon.hidden = true;
    const rendre = document.createElement("button");
    rendre.className = "btn btn-accent btn-sm";
    rendre.textContent = dejaRendu ? "Enregistrer les modifications" : "Rendre le travail";

    const envoyer = async (definitif) => {
      brouillon.disabled = rendre.disabled = true;
      try {
        let fichiers = rendu ? (rendu.fichiers || []) : [];
        if (fFichiers) {
          const lecture = fFichiers.lire();
          if (lecture.nouveaux.length) toast("Envoi de vos fichiers…");
          fichiers = await finaliserFichiers("rendus/" + exo.id + "/" + S.user.id, lecture);
        }
        const { error } = await sb.rpc("enregistrer_rendu", {
          p_exercice: exo.id,
          p_texte: fTexte ? fTexte.ctrl.value : "",
          p_lien: fLien ? fLien.ctrl.value.trim() : "",
          p_reponses: reponses,
          p_rendre: definitif,
          p_fichiers: fichiers,
        });
        if (error) throw error;
        toast(dejaRendu ? "Rendu mis à jour."
                        : definitif ? "Travail rendu." : "Brouillon enregistré.");
        await rafraichir();
      } catch (err) {
        toast(messageErreur(err), "erreur");
        brouillon.disabled = rendre.disabled = false;
      }
    };
    brouillon.onclick = () => envoyer(false);
    rendre.onclick = () => {
      // Compléter un rendu déjà envoyé ne mérite pas de confirmation :
      // rien n'est figé, et demander à chaque fichier serait pénible.
      if (dejaRendu) return envoyer(true);
      // Pour le premier envoi, on annonce ce qui restera possible —
      // et surtout jusqu'à quand.
      const suite = exo.date_limite
        ? `Vous pourrez encore le compléter jusqu'au ${dateLimiteLisible(exo.date_limite)}.`
        : "Vous pourrez encore le compléter tant que votre formateur ne l'a pas corrigé.";
      if (confirm(`Rendre ce travail ?\n\n${suite}`)) envoyer(true);
    };
    actions.append(brouillon, rendre);
    box.append(actions);
  }

  if (rendu && (rendu.note || rendu.commentaire)) {
    const retour = document.createElement("div");
    retour.className = "retour";
    const t = document.createElement("div");
    t.className = "retour-lu";
    t.textContent = (rendu.note ? "Note : " + rendu.note + "\n" : "") + (rendu.commentaire || "");
    retour.append(t);
    box.append(retour);
  }

  carte.append(box);
  return carte;
}

function formulaireExercice(exo) {
  const e = exo || {};
  const ouvrir = (corriges) => {
    const corps = document.createElement("div");
    corps.className = "form-vertical";
    const fTitre = champ({ label: "Titre du travail", value: e.titre || "", placeholder: "Câblage d'un va-et-vient" });
    const fConsigne = champ({ label: "Consigne", type: "textarea", value: e.consigne || "" });
    const cTexte = caseACocher("Demander une réponse écrite", e.id ? e.attend_texte : true);
    const cLien = caseACocher("Demander un fichier ou un lien", e.id ? e.attend_lien : false);
    const lignes = document.createElement("div");
    lignes.className = "row wrap";
    lignes.append(cTexte, cLien);
    const fFichiers = zoneFichiers(e.documents, {
      label: "Documents joints au travail",
      aide: "PDF, Word, diaporama, image, vidéo… jusqu'à 25 Mo par fichier. Visibles par les apprenants concernés.",
    });
    const fLienExterne = champ({
      label: "Lien externe (facultatif)",
      value: e.lien || "", placeholder: "https://…",
      hint: "Vidéo, site, dossier partagé… en complément des documents joints.",
    });
    const fDate = champ({
      label: "Date limite de remise (facultatif)",
      type: "date", value: jourDe(e.date_limite),
      hint: "Le dépôt ferme ce jour-là à 23 h 59. Jusque-là, l'apprenant peut "
          + "compléter sa copie. Laissez vide pour ne pas fixer d'échéance.",
    });
    const fClasses = choixClasses(e.id ? e.classes : codesClasses());
    const qcm = editeurQcm(e.questions || [], corriges || []);
    const cPublie = caseACocher("Visible par les apprenants", e.id ? e.publie : true);
    corps.append(fTitre, fConsigne, lignes, fFichiers, fLienExterne, fDate, fClasses, qcm, cPublie);

    ouvrirModale({
      titre: e.id ? "Modifier le travail" : "Nouveau travail",
      corps,
      onOk: async () => {
        const classes = fClasses.lire();
        if (!classes.length) { toast("Cochez au moins une classe.", "erreur"); return false; }
        const lecture = fFichiers.lire();
        if (lecture.nouveaux.length) toast("Envoi des documents…");
        const q = qcm.lire();
        const { data: id, error } = await sb.rpc("sauver_exercice", {
          p_id: e.id || null,
          p_titre: fTitre.ctrl.value.trim() || "Nouveau travail",
          p_consigne: fConsigne.ctrl.value,
          p_attend_texte: cTexte.ctrl.checked,
          p_attend_lien: cLien.ctrl.checked,
          p_questions: q.questions, p_corriges: q.corriges,
          p_publie: cPublie.ctrl.checked, p_classes: classes,
          p_lien: fLienExterne.ctrl.value.trim(),
          p_date_limite: finDeJournee(fDate.ctrl.value),
        });
        if (error) throw error;

        const documents = await finaliserFichiers("exercices/" + id, lecture);
        const { error: e2 } = await sb.rpc("maj_documents", {
          p_type: "exercices", p_id: id, p_documents: documents,
        });
        if (e2) throw e2;

        toast(e.id ? "Travail enregistré." : "Travail créé.");
        await rafraichir();
      },
    });
  };

  if (e.id) {
    sb.rpc("corriges_exercice", { p_id: e.id }).then(({ data, error }) => {
      if (error) toast(messageErreur(error), "erreur");
      ouvrir(data || []);
    });
  } else ouvrir([]);
}

$("#btn-nouvel-exercice").onclick = () => formulaireExercice(null);

/* ------------------------------------------------------------------ */
/* 12. Mes travaux                                                      */
/* ------------------------------------------------------------------ */
function dessinerMesTravaux() {
  const zone = $("#liste-mestravaux");
  zone.innerHTML = "";
  const mes = S.rendus.filter((r) => r.apprenant_id === S.user.id);
  if (!mes.length) {
    zone.innerHTML = `<div class="empty">Vous n'avez encore rien enregistré. Rendez-vous dans l'onglet « Travail à rendre ».</div>`;
    return;
  }
  mes.forEach((r) => {
    const exo = S.exercices.find((x) => x.id === r.exercice_id);
    const carte = document.createElement("div");
    carte.className = "carte";
    let html = `<div class="carte-head"><h3>${esc(exo ? exo.titre : "Travail supprimé")}</h3>
      <span class="pill ${r.statut === "rendu" ? "ok" : "neutre"}">${esc(r.statut)}</span></div>`;
    if (r.texte) html += `<p class="desc">${esc(r.texte)}</p>`;
    if (r.lien) html += `<p><a href="${esc(r.lien)}" target="_blank" rel="noopener">Votre lien ↗</a></p>`;
    if (r.total) html += `<div class="qcm-score">Score QCM : ${esc(r.score)} / ${esc(r.total)}</div>`;
    html += `<div class="chip-row"><span class="chip tag">${esc(dateCourte(r.maj_le))}</span></div>`;
    if (r.note || r.commentaire) {
      html += `<div class="retour"><div class="retour-lu">${esc((r.note ? "Note : " + r.note + "\n" : "") + (r.commentaire || ""))}</div></div>`;
    } else if (r.statut === "rendu") {
      html += `<p class="hint">En attente de correction.</p>`;
    }
    carte.innerHTML = html;
    if ((r.fichiers || []).length) {
      carte.insertBefore(listeDocuments(r.fichiers, "Vos fichiers"), carte.querySelector(".chip-row"));
    }
    zone.append(carte);
  });
}

/* ------------------------------------------------------------------ */
/* 13. Examens                                                          */
/* ------------------------------------------------------------------ */
/** Ce qu'on affiche à la place du score quand l'épreuve n'avait pas de QCM. */
function resultatTentative(t) {
  if (t.total) return t.score + " / " + t.total;
  return (t.fichiers || []).length ? "copie rendue" : "sans QCM";
}

function dessinerExamens() {
  const zone = $("#liste-examens");
  zone.innerHTML = "";
  $("#examens-intro").textContent = estFormateur()
    ? "Créez des épreuves chronométrées : QCM, sujet en pièce jointe, ou les deux. Chaque apprenant n'a droit qu'à une seule tentative."
    : "Épreuve chronométrée, une seule tentative, navigation bloquée pendant l'épreuve.";

  const liste = estFormateur()
    ? S.examens.filter((x) => passeFiltre("examens", x.classes))
    : S.examens.filter((x) => x.publie);
  if (!liste.length) {
    zone.innerHTML = `<div class="empty">${estFormateur()
      ? "Aucun examen pour cette sélection."
      : "Aucun examen n'est ouvert pour votre classe."}</div>`;
    return;
  }

  liste.forEach((x) => {
    const carte = document.createElement("div");
    carte.className = "carte";
    const nbQ = (x.questions || []).length;
    let html = `<div class="carte-head"><h3>${esc(x.titre)}</h3></div>`;
    if (x.consigne) html += `<p class="desc">${esc(x.consigne)}</p>`;
    html += `<div class="exam-meta">
      <span>⏱️ ${esc(x.duree_minutes)} minutes</span>
      <span>${nbQ ? `❓ ${esc(nbQ)} question${nbQ > 1 ? "s" : ""}` : "📄 épreuve sur document"}</span>
      ${x.demande_fichier ? "<span>📎 copie à joindre</span>" : ""}
      <span>🔒 1 tentative</span></div>`;
    let chips = estFormateur() ? pastillesClasses(x.classes) : "";
    if (!x.publie) chips += `<span class="chip warn">non ouvert</span>`;
    if (chips) html += `<div class="chip-row">${chips}</div>`;
    carte.innerHTML = html;

    if (estFormateur() && (x.documents || []).length) {
      carte.append(listeDocuments(x.documents, "Pièces jointes de l'épreuve"));
    }

    if (estFormateur()) {
      const tents = S.tentatives.filter((t) => t.examen_id === x.id && t.termine_le);
      const info = document.createElement("p");
      info.className = "hint";
      info.textContent = tents.length
        ? `${tents.length} tentative${tents.length > 1 ? "s" : ""} terminée${tents.length > 1 ? "s" : ""}.`
        : "Aucune tentative pour l'instant.";
      const actions = document.createElement("div");
      actions.className = "row wrap";
      const mod = document.createElement("button");
      mod.className = "btn btn-ghost btn-sm";
      mod.textContent = "Modifier";
      mod.onclick = () => formulaireExamen(x);
      const bascule = document.createElement("button");
      bascule.className = "btn btn-ghost btn-sm";
      bascule.textContent = x.publie ? "Fermer l'examen" : "Ouvrir l'examen";
      bascule.onclick = async () => {
        const { error } = await sb.rpc("sauver_examen", {
          p_id: x.id, p_titre: x.titre, p_consigne: x.consigne,
          p_duree: x.duree_minutes, p_questions: null, p_corriges: null,
          p_publie: !x.publie, p_classes: null, p_demande_fichier: null,
        });
        if (error) return toast(messageErreur(error), "erreur");
        toast(x.publie ? "Examen fermé." : "Examen ouvert aux apprenants.");
        await rafraichir();
      };
      const sup = document.createElement("button");
      sup.className = "btn btn-danger btn-sm";
      sup.textContent = "Supprimer";
      sup.onclick = async () => {
        if (!confirm(`Supprimer « ${x.titre} » et toutes les tentatives ?`)) return;
        await retirerFichiers(
          (x.documents || []).map((d) => d.chemin).concat(cheminsDesCopies(x.id)));
        const { error } = await sb.rpc("supprimer_examen", { p_id: x.id });
        if (error) return toast(messageErreur(error), "erreur");
        toast("Examen supprimé.");
        await rafraichir();
      };
      actions.append(mod, bascule, sup);
      carte.append(info, actions);

      if (tents.length) {
        const wrap = document.createElement("div");
        wrap.className = "suivi-wrap";
        let t = `<table class="suivi"><thead><tr><th>Apprenant</th><th>Classe</th><th>Score</th><th>Terminé</th><th></th></tr></thead><tbody>`;
        tents.forEach((tt) => {
          t += `<tr><td>${esc(nomDe(tt.apprenant_id))}</td>
            <td>${esc(libelleClasse(classeDe(tt.apprenant_id)))}</td>
            <td class="mono">${esc(resultatTentative(tt))}</td>
            <td>${esc(dateCourte(tt.termine_le))}</td>
            <td><button class="btn btn-ghost btn-sm" data-reset="${esc(tt.apprenant_id)}">Réinitialiser</button></td></tr>`;
        });
        wrap.innerHTML = t + `</tbody></table>`;
        $$("button[data-reset]", wrap).forEach((b) => {
          b.onclick = async () => {
            if (!confirm("Autoriser une nouvelle tentative pour cet apprenant ?")) return;
            const { error } = await sb.rpc("reinitialiser_tentative", { p_examen: x.id, p_apprenant: b.dataset.reset });
            if (error) return toast(messageErreur(error), "erreur");
            toast("Nouvelle tentative autorisée.");
            await rafraichir();
          };
        });
        carte.append(wrap);
      }
      zone.append(carte);
      return;
    }

    const tent = S.tentatives.find((t) => t.examen_id === x.id && t.apprenant_id === S.user.id);
    if (tent && tent.termine_le) {
      const res = document.createElement("div");
      res.className = "rendu-box";
      res.innerHTML = `<div class="rendu-meta"><span class="pill ok">terminé</span>
        <span class="qcm-score">${tent.total
          ? "Score : " + esc(tent.score) + " / " + esc(tent.total)
          : ((tent.fichiers || []).length ? "Copie rendue" : "Épreuve terminée")}</span></div>
        <p class="hint">Vous avez déjà passé cet examen.</p>`;
      carte.append(res);
      if ((tent.fichiers || []).length) res.append(listeDocuments(tent.fichiers, "Votre copie"));
      if (tent.note || tent.commentaire) {
        const r = document.createElement("div");
        r.className = "retour";
        r.innerHTML = `<div class="retour-lu">${esc(
          (tent.note ? "Note : " + tent.note + "\n" : "") + (tent.commentaire || ""))}</div>`;
        res.append(r);
      }
    } else {
      const warn = document.createElement("p");
      warn.className = "exam-warn";
      warn.textContent = "Une fois démarré, le chronomètre ne s'arrête plus et vous ne pourrez pas quitter l'épreuve.";
      if (x.demande_fichier) {
        const d = document.createElement("p");
        d.className = "hint";
        d.textContent = "Vous devrez joindre votre copie (photo, PDF, document) avant de rendre.";
        carte.append(d);
      }
      if ((x.documents || []).length) {
        const d = document.createElement("p");
        d.className = "hint";
        const n = x.documents.length;
        d.textContent = `${n} document${n > 1 ? "s" : ""} joint${n > 1 ? "s" : ""} : ${n > 1 ? "ils seront consultables" : "il sera consultable"} pendant l'épreuve.`;
        carte.append(d);
      }
      const go = document.createElement("button");
      go.className = "btn btn-accent";
      go.style.alignSelf = "flex-start";
      go.textContent = tent ? "Reprendre l'examen" : "Démarrer l'examen";
      go.onclick = () => demarrerExamen(x);
      carte.append(warn, go);
    }
    zone.append(carte);
  });
}

function formulaireExamen(exam) {
  const e = exam || {};
  const ouvrir = (corriges) => {
    const corps = document.createElement("div");
    corps.className = "form-vertical";
    const fTitre = champ({ label: "Titre de l'examen", value: e.titre || "", placeholder: "Évaluation — installation domotique" });
    const fConsigne = champ({ label: "Consigne", type: "textarea", value: e.consigne || "" });
    const fDuree = champ({ label: "Durée (minutes)", type: "number", value: e.duree_minutes || 20, min: 1 });
    const fFichiers = zoneFichiers(e.documents, {
      label: "Pièces jointes de l'épreuve",
      aide: "PDF, document Word, diaporama, vidéo… Ces documents seront consultables par l'apprenant pendant l'épreuve.",
    });
    const fClasses = choixClasses(e.id ? e.classes : codesClasses());
    const qcm = editeurQcm(e.questions || [], corriges || []);
    const cCopie = caseACocher("Demander à l'apprenant de joindre sa copie (fichier)",
      e.id ? !!e.demande_fichier : false);
    const aideCopie = document.createElement("p");
    aideCopie.className = "hint";
    aideCopie.textContent = "Photo du montage, PDF, document Word… L'apprenant la joint avant de "
      + "rendre, et vous la retrouvez dans « Travaux reçus ». Un examen peut n'être qu'un sujet "
      + "joint, sans aucune question.";
    const cPublie = caseACocher("Ouvrir l'examen aux apprenants", e.id ? e.publie : false);
    corps.append(fTitre, fConsigne, fDuree, fFichiers, fClasses, qcm, cCopie, aideCopie, cPublie);

    ouvrirModale({
      titre: e.id ? "Modifier l'examen" : "Nouvel examen",
      corps,
      onOk: async () => {
        const classes = fClasses.lire();
        if (!classes.length) { toast("Cochez au moins une classe.", "erreur"); return false; }
        const q = qcm.lire();
        const lecture = fFichiers.lire();
        const aDesDocuments = lecture.gardes.length + lecture.nouveaux.length > 0;
        if (!q.questions.length && !aDesDocuments) {
          toast("Ajoutez au moins une question complète (énoncé + 2 réponses), "
            + "ou joignez le sujet en pièce jointe.", "erreur");
          return false;
        }
        if (!q.questions.length && !cCopie.ctrl.checked) {
          toast("Sans question, l'apprenant n'a rien à rendre : cochez « Demander à "
            + "l'apprenant de joindre sa copie ».", "erreur");
          return false;
        }
        if (lecture.nouveaux.length) toast("Envoi des documents…");

        const { data: idExam, error } = await sb.rpc("sauver_examen", {
          p_id: e.id || null,
          p_titre: fTitre.ctrl.value.trim() || "Nouvel examen",
          p_consigne: fConsigne.ctrl.value,
          p_duree: Math.max(1, parseInt(fDuree.ctrl.value, 10) || 20),
          p_questions: q.questions, p_corriges: q.corriges,
          p_publie: cPublie.ctrl.checked, p_classes: classes,
          p_demande_fichier: cCopie.ctrl.checked,
        });
        if (error) throw error;

        const documents = await finaliserFichiers("examens/" + idExam, lecture);
        const { error: e2 } = await sb.rpc("maj_documents", {
          p_type: "examens", p_id: idExam, p_documents: documents,
        });
        if (e2) throw e2;

        toast(e.id ? "Examen enregistré." : "Examen créé.");
        await rafraichir();
      },
    });
  };

  if (e.id) {
    sb.rpc("corriges_examen", { p_id: e.id }).then(({ data, error }) => {
      if (error) toast(messageErreur(error), "erreur");
      ouvrir(data || []);
    });
  } else ouvrir([]);
}

$("#btn-nouvel-examen").onclick = () => formulaireExamen(null);

/* ---------------- moteur d'examen ---------------- */
function avantFermeture(e) { e.preventDefault(); e.returnValue = ""; return ""; }

async function demarrerExamen(examen) {
  const { data, error } = await sb.rpc("demarrer_tentative", { p_examen: examen.id });
  if (error) return toast(messageErreur(error), "erreur");

  const finAt = new Date(data.demarre_le).getTime() + examen.duree_minutes * 60000;
  S.examEnCours = { examen, reponses: {}, finAt, timer: null };
  if (Date.now() >= finAt) return terminerExamen(true);

  document.documentElement.dataset.examActif = "true";
  window.addEventListener("beforeunload", avantFermeture);

  $("#exam-titre").textContent = examen.titre;
  $("#exam-consigne").textContent = examen.consigne || "";
  const zoneDocs = $("#exam-docs");
  zoneDocs.innerHTML = "";
  if ((examen.documents || []).length) {
    zoneDocs.append(listeDocuments(examen.documents, "Documents de l'épreuve"));
  }
  const zone = $("#exam-questions");
  zone.innerHTML = "";
  if ((examen.questions || []).length) {
    zone.append(rendreQcm(examen.questions, { mode: "repondre", reponses: S.examEnCours.reponses }));
  }

  const zoneCopie = $("#exam-copie");
  zoneCopie.innerHTML = "";
  if (examen.demande_fichier) {
    const zf = zoneFichiers([], {
      label: "Votre copie",
      aide: "Photo de votre montage, PDF, document Word… Elle part au moment où vous rendez l'examen.",
    });
    S.examEnCours.zoneCopie = zf;
    zoneCopie.append(zf);
  }
  $("#exam-scene").hidden = false;

  const tic = () => {
    if (!S.examEnCours) return;
    const reste = (S.examEnCours.finAt - Date.now()) / 1000;
    $("#exam-timer").textContent = mmss(reste);
    if (reste <= 0) terminerExamen(true);
  };
  tic();
  S.examEnCours.timer = setInterval(tic, 1000);
}

async function terminerExamen(automatique) {
  const en = S.examEnCours;
  if (!en || en.remiseEnCours) return;   // pas deux remises en même temps
  const zf = en.zoneCopie || null;

  if (!automatique) {
    if (zf) {
      const l = zf.lire();
      if (!l.gardes.length && !l.nouveaux.length) {
        return toast("Joignez votre copie avant de rendre l'examen.", "erreur");
      }
    }
    const nb = Object.keys(en.reponses).length;
    const total = (en.examen.questions || []).length;
    const msg = nb < total
      ? `Il vous reste ${total - nb} question(s) sans réponse. Rendre quand même ?`
      : "Rendre définitivement cet examen ?";
    if (!confirm(msg)) return;
  }

  // La copie part avant la remise : ensuite, le dépôt est refermé.
  en.remiseEnCours = true;
  let fichiers = [];
  if (zf) {
    const l = zf.lire();
    if (l.nouveaux.length) toast("Envoi de votre copie…");
    try {
      fichiers = await finaliserFichiers("copies/" + en.examen.id + "/" + S.user.id, l);
    } catch (err) {
      if (!automatique) {
        en.remiseEnCours = false;
        return toast(messageErreur(err), "erreur");
      }
      toast("Votre copie n'a pas pu être envoyée : " + messageErreur(err), "erreur");
    }
  }

  clearInterval(en.timer);
  S.examEnCours = null;
  window.removeEventListener("beforeunload", avantFermeture);
  delete document.documentElement.dataset.examActif;
  $("#exam-scene").hidden = true;

  const { data, error } = await sb.rpc("soumettre_tentative", {
    p_examen: en.examen.id, p_reponses: en.reponses, p_fichiers: fichiers,
  });
  if (error) toast(messageErreur(error), "erreur");
  else {
    const debut = automatique ? "Temps écoulé. " : "Examen rendu. ";
    toast(debut + (data.total
      ? `Score : ${data.score} / ${data.total}`
      : (fichiers.length ? "Votre copie a bien été transmise." : "")));
  }
  await rafraichir();
}

$("#btn-rendre-examen").onclick = () => terminerExamen(false);
$("#btn-rendre-examen-bas").onclick = () => terminerExamen(false);

/* ------------------------------------------------------------------ */
/* 14. Mes résultats                                                    */
/* ------------------------------------------------------------------ */
function dessinerMesResultats() {
  const zone = $("#bloc-mesresultats");
  const lignes = [];
  S.rendus.filter((r) => r.apprenant_id === S.user.id && r.total).forEach((r) => {
    const exo = S.exercices.find((x) => x.id === r.exercice_id);
    lignes.push({ type: "Travail", titre: exo ? exo.titre : "—", score: r.score, total: r.total, date: r.maj_le });
  });
  S.tentatives.filter((t) => t.apprenant_id === S.user.id && t.termine_le).forEach((t) => {
    const ex = S.examens.find((x) => x.id === t.examen_id);
    lignes.push({
      type: "Examen", titre: ex ? ex.titre : "—", score: t.score, total: t.total,
      date: t.termine_le, note: t.note, commentaire: t.commentaire,
      copie: (t.fichiers || []).length > 0,
    });
  });

  if (!lignes.length) {
    zone.innerHTML = `<div class="empty">Aucun score pour l'instant. Vos résultats de QCM et d'examens apparaîtront ici.</div>`;
    return;
  }
  lignes.sort((a, b) => new Date(b.date) - new Date(a.date));
  const pts = lignes.reduce((s, l) => s + l.score, 0);
  const max = lignes.reduce((s, l) => s + l.total, 0);
  const resultat = (l) => {
    if (l.total) return l.score + " / " + l.total;
    return l.copie ? "copie rendue" : "terminé";
  };

  let html = `<div class="stats-row" style="margin-bottom:16px">
    ${statCard(lignes.length, "évaluations")}
    ${statCard(pts + " / " + max, "points obtenus")}
    ${statCard((max ? Math.round((pts / max) * 100) : 0) + " %", "moyenne générale")}</div>`;
  html += `<div class="suivi-wrap"><table class="suivi"><thead><tr>
    <th>Type</th><th>Intitulé</th><th>Résultat</th><th>Retour du formateur</th><th>Date</th></tr></thead><tbody>`;
  lignes.forEach((l) => {
    const retour = [l.note, l.commentaire].filter(Boolean).join(" — ");
    html += `<tr><td><span class="pill ${l.type === "Examen" ? "warn" : "acc"}">${esc(l.type)}</span></td>
      <td>${esc(l.titre)}</td><td class="mono">${esc(resultat(l))}</td>
      <td>${retour ? esc(retour) : '<span class="hint">—</span>'}</td>
      <td>${esc(dateCourte(l.date))}</td></tr>`;
  });
  zone.innerHTML = html + `</tbody></table></div>`;
}

/* ------------------------------------------------------------------ */
/* 15. Travaux reçus                                                    */
/* ------------------------------------------------------------------ */
/**
 * Les travaux reçus, regroupés par intitulé.
 *
 * Une classe entière rend le même exercice : à plat, les copies d'un
 * même travail se retrouvaient dispersées entre celles des autres,
 * et il fallait corriger en sautant d'un sujet à l'autre. On les
 * range donc par travail, dans l'ordre alphabétique de l'intitulé,
 * puis par nom d'élève à l'intérieur de chaque groupe.
 */
function dessinerTravauxRecus() {
  const zone = $("#bloc-travaux");
  zone.innerHTML = "";
  const pourMoi = (id) => S.filtres.travaux === "*" || classeDe(id) === S.filtres.travaux;
  const rendus = S.rendus.filter((r) => r.statut === "rendu" && pourMoi(r.apprenant_id));
  const copies = S.tentatives.filter((t) =>
    t.termine_le && (t.fichiers || []).length && pourMoi(t.apprenant_id));

  if (!rendus.length && !copies.length) {
    zone.innerHTML = `<div class="empty">Aucun travail rendu pour cette sélection.</div>`;
    return;
  }

  // Une seule collection : chaque copie sait de quel travail elle relève.
  const copiesRecues = [];
  rendus.forEach((r) => {
    const exo = S.exercices.find((x) => x.id === r.exercice_id);
    copiesRecues.push({
      titre: exo ? exo.titre : "Travail supprimé",
      examen: false,
      eleve: nomDe(r.apprenant_id),
      corrige: !!(r.note || r.commentaire),
      batir: () => carteRenduRecu(r, exo),
    });
  });
  copies.forEach((t) => {
    const ex = S.examens.find((x) => x.id === t.examen_id);
    copiesRecues.push({
      titre: ex ? ex.titre : "Examen supprimé",
      examen: true,
      eleve: nomDe(t.apprenant_id),
      corrige: !!(t.note || t.commentaire),
      batir: () => carteCopieRecue(t, ex),
    });
  });

  // Un exercice et une épreuve peuvent porter le même nom : on ne les
  // mélange pas dans un même groupe.
  const groupes = new Map();
  copiesRecues.forEach((c) => {
    const cle = (c.examen ? "examen" : "travail") + "\u0000" + c.titre;
    if (!groupes.has(cle)) groupes.set(cle, { titre: c.titre, examen: c.examen, copies: [] });
    groupes.get(cle).copies.push(c);
  });

  const parTitre = (a, b) => (a.titre || "").localeCompare(b.titre || "", "fr",
    { sensitivity: "base", numeric: true });
  const parEleve = (a, b) => (a.eleve || "").localeCompare(b.eleve || "", "fr",
    { sensitivity: "base", numeric: true });

  const ordonnes = [...groupes.values()].sort(
    (a, b) => parTitre(a, b) || (a.examen === b.examen ? 0 : a.examen ? 1 : -1));

  ordonnes.forEach((g) => {
    g.copies.sort(parEleve);
    const aCorriger = g.copies.filter((c) => !c.corrige).length;

    const bloc = document.createElement("section");
    bloc.className = "groupe-travaux";

    const tete = document.createElement("div");
    tete.className = "groupe-tete";
    const h = document.createElement("h3");
    h.textContent = g.titre;
    const compte = document.createElement("span");
    compte.className = "chip";
    const n = g.copies.length;
    compte.textContent = `${n} copie${n > 1 ? "s" : ""}`;
    tete.append(h, compte);
    if (g.examen) {
      const e = document.createElement("span");
      e.className = "chip warn";
      e.textContent = "examen";
      tete.append(e);
    }
    // Ce qui reste à faire saute aux yeux sans ouvrir le groupe.
    const reste = document.createElement("span");
    reste.className = aCorriger ? "chip acc" : "chip ok";
    reste.textContent = aCorriger
      ? `${aCorriger} à corriger`
      : "tout est corrigé";
    tete.append(reste);
    bloc.append(tete);

    const liste = document.createElement("div");
    liste.className = "liste";
    g.copies.forEach((c) => liste.append(c.batir()));
    bloc.append(liste);
    zone.append(bloc);
  });
}

/** La fiche d'un travail rendu par un apprenant, avec sa correction. */
function carteRenduRecu(r, exo) {
  const carte = document.createElement("div");
  carte.className = "carte";
  let html = `<div class="carte-head">
    <h3>${esc(nomDe(r.apprenant_id))}</h3>
    <span class="pill ${r.note || r.commentaire ? "ok" : "neutre"}">${r.note || r.commentaire ? "corrigé" : "à corriger"}</span></div>
    <div class="rendu-meta">
    <span class="chip acc">${esc(libelleClasse(classeDe(r.apprenant_id)))}</span>
    <span class="hint">rendu le ${esc(dateCourte(r.maj_le))}</span></div>`;
  if (r.texte) html += `<div class="rendu-box"><p class="desc">${esc(r.texte)}</p></div>`;
  if (r.lien) html += `<p><a href="${esc(r.lien)}" target="_blank" rel="noopener">Lien de l'apprenant ↗</a></p>`;
  if (r.total) html += `<div class="qcm-score">Score QCM : ${esc(r.score)} / ${esc(r.total)}</div>`;
  carte.innerHTML = html;
  if ((r.fichiers || []).length) carte.append(listeDocuments(r.fichiers, "Fichiers rendus"));
  carte.append(zoneCorrection(r.note, r.commentaire, async (note, commentaire) =>
    sb.rpc("noter_rendu", { p_rendu: r.id, p_note: note, p_commentaire: commentaire })));
  return carte;
}

/** La fiche d'une copie d'examen déposée pendant l'épreuve. */
function carteCopieRecue(t, ex) {
  const carte = document.createElement("div");
  carte.className = "carte";
  const corrige = t.note || t.commentaire;
  let html = `<div class="carte-head">
    <h3>${esc(nomDe(t.apprenant_id))}</h3>
    <span class="pill ${corrige ? "ok" : "neutre"}">${corrige ? "corrigé" : "à corriger"}</span></div>
    <div class="rendu-meta">
    <span class="chip acc">${esc(libelleClasse(classeDe(t.apprenant_id)))}</span>
    <span class="chip warn">copie d'examen</span>
    <span class="hint">rendu le ${esc(dateCourte(t.termine_le))}</span></div>`;
  if (t.total) html += `<div class="qcm-score">Score QCM : ${esc(t.score)} / ${esc(t.total)}</div>`;
  carte.innerHTML = html;
  carte.append(listeDocuments(t.fichiers, "Copie de l'apprenant"));
  carte.append(zoneCorrection(t.note, t.commentaire, async (note, commentaire) =>
    sb.rpc("noter_tentative", { p_tentative: t.id, p_note: note, p_commentaire: commentaire })));
  return carte;
}

/** Les deux champs de correction et leur bouton, identiques des deux côtés. */
function zoneCorrection(note, commentaire, enregistrer) {
  const retour = document.createElement("div");
  retour.className = "retour";
  const fNote = champ({ label: "Note ou appréciation", value: note || "", placeholder: "16/20 · Acquis · À revoir…" });
  const fComm = champ({ label: "Commentaire", type: "textarea", value: commentaire || "" });
  const btn = document.createElement("button");
  btn.className = "btn btn-accent btn-sm";
  btn.style.alignSelf = "flex-start";
  btn.textContent = "Enregistrer la correction";
  btn.onclick = async () => {
    btn.disabled = true;
    const { error } = await enregistrer(fNote.ctrl.value.trim(), fComm.ctrl.value);
    btn.disabled = false;
    if (error) return toast(messageErreur(error), "erreur");
    toast("Correction envoyée à l'apprenant.");
    await rafraichir();
  };
  retour.append(fNote, fComm, btn);
  return retour;
}

/* ------------------------------------------------------------------ */
/* 16. Élèves — création et gestion des comptes                         */
/* ------------------------------------------------------------------ */
/* ---------------- entretien du stockage ---------------- */
async function dessinerStockage() {
  const zone = $("#bloc-stockage");
  if (!zone) return;
  zone.innerHTML = "";

  const titre = document.createElement("div");
  titre.className = "section-title";
  titre.style.marginTop = "26px";
  titre.textContent = "Entretien du stockage";

  const texte = document.createElement("p");
  texte.className = "hint";
  texte.textContent = "Recherche les fichiers qui ne sont plus rattachés à aucun cours, "
    + "aucun travail ni aucun examen — par exemple ceux d'un contenu supprimé avant la "
    + "version 12. Ils occupent de la place sans plus servir à rien.";

  const bouton = document.createElement("button");
  bouton.className = "btn btn-ghost btn-sm";
  bouton.style.alignSelf = "flex-start";
  bouton.textContent = "Chercher les fichiers inutiles";

  const resultat = document.createElement("div");
  resultat.style.marginTop = "10px";

  bouton.onclick = async () => {
    bouton.disabled = true;
    bouton.textContent = "Recherche…";
    const { data, error } = await sb.rpc("fichiers_orphelins");
    bouton.disabled = false;
    bouton.textContent = "Chercher les fichiers inutiles";
    if (error) return toast(messageErreur(error), "erreur");

    const liste = data || [];
    resultat.innerHTML = "";
    if (!liste.length) {
      resultat.innerHTML = `<div class="empty">Rien à jeter : chaque fichier stocké
        est bien rattaché à un contenu.</div>`;
      return;
    }
    const total = liste.reduce((s, f) => s + Number(f.taille || 0), 0);
    const info = document.createElement("p");
    const pluriel = liste.length > 1 ? "s" : "";
    info.innerHTML = `<strong>${liste.length} fichier${pluriel} inutile${pluriel}</strong>`
      + `, soit ${esc(poids(total))} à récupérer.`;

    const detail = document.createElement("div");
    detail.className = "docs";
    liste.slice(0, 12).forEach((f) => {
      const l = document.createElement("div");
      l.className = "doc";
      l.innerHTML = `<span class="doc-ic">${iconeFichier(f.chemin)}</span>
        <span class="doc-nom">${esc(f.chemin)}</span>
        <span class="doc-taille">${esc(poids(Number(f.taille || 0)))}</span>`;
      detail.append(l);
    });
    if (liste.length > 12) {
      const p = document.createElement("p");
      p.className = "hint";
      p.textContent = `… et ${liste.length - 12} autre(s).`;
      detail.append(p);
    }

    const vider = document.createElement("button");
    vider.className = "btn btn-danger btn-sm";
    vider.style.marginTop = "10px";
    vider.textContent = `Supprimer ces ${liste.length} fichier(s)`;
    vider.onclick = async () => {
      if (!confirm(
        `Supprimer définitivement ${liste.length} fichier(s) et récupérer ${poids(total)} ?\n\n` +
        `Ces fichiers ne sont rattachés à aucun contenu de l'application. ` +
        `Cette action est irréversible.`
      )) return;
      vider.disabled = true;
      await retirerFichiers(liste.map((f) => f.chemin));
      vider.disabled = false;
      toast(`Place récupérée : ${poids(total)}.`);
      bouton.onclick();
    };

    resultat.append(info, detail, vider);
  };

  zone.append(titre, texte, bouton, resultat);
}

function dessinerEleves() {
  const zone = $("#bloc-eleves");
  dessinerStockage();
  const liste = S.profils.filter((p) =>
    S.filtres.eleves === "*" || p.classe === S.filtres.eleves);

  if (!liste.length) {
    zone.innerHTML = `<div class="empty">Aucun compte pour cette sélection. Cliquez sur « + Nouvel apprenant » pour en créer un.</div>`;
    return;
  }

  let html = `<div class="suivi-wrap"><table class="suivi"><thead><tr>
    <th>Nom</th><th>Identifiant</th><th>Classe</th><th>Rôle</th><th>Rendus</th><th>Examens</th><th></th>
    </tr></thead><tbody>`;
  liste.forEach((p) => {
    const nbR = S.rendus.filter((r) => r.apprenant_id === p.id && r.statut === "rendu").length;
    const nbE = S.tentatives.filter((t) => t.apprenant_id === p.id && t.termine_le).length;
    const moi = p.id === S.user.id;
    html += `<tr>
      <td><strong>${esc(p.nom || "sans nom")}</strong>${moi ? ' <span class="hint">(vous)</span>' : ""}</td>
      <td class="mono">${esc(p.identifiant || "—")}</td>
      <td>${p.classe ? `<span class="chip acc">${esc(libelleClasse(p.classe))}</span>` : '<span class="hint">—</span>'}</td>
      <td><span class="pill ${p.role === "formateur" ? "ok" : "neutre"}">${esc(p.role)}</span></td>
      <td class="mono">${nbR}</td><td class="mono">${nbE}</td>
      <td><div class="row wrap" style="gap:6px">
        <button class="btn btn-ghost btn-sm" data-fiche="${esc(p.id)}">Modifier</button>
        ${moi ? "" : `<button class="btn btn-danger btn-sm" data-suppr="${esc(p.id)}">Supprimer</button>`}
      </div></td></tr>`;
  });
  zone.innerHTML = html + `</tbody></table></div>`;

  $$("button[data-fiche]", zone).forEach((b) => {
    b.onclick = () => fiche(S.profils.find((p) => p.id === b.dataset.fiche));
  });
  $$("button[data-suppr]", zone).forEach((b) => {
    b.onclick = async () => {
      const p = S.profils.find((x) => x.id === b.dataset.suppr);
      if (!confirm(
        `Supprimer définitivement le compte de ${p.nom} ?\n\n` +
        `Ses travaux rendus, ses notes et ses résultats d'examen seront effacés. ` +
        `Cette action est irréversible.`
      )) return;
      b.disabled = true;
      // ses rendus et ses copies d'examen quittent aussi le stockage
      await retirerFichiers(
        S.rendus.filter((r) => r.apprenant_id === p.id)
          .flatMap((r) => (r.fichiers || []).map((d) => d.chemin))
          .concat(S.tentatives.filter((t) => t.apprenant_id === p.id)
            .flatMap((t) => (t.fichiers || []).map((d) => d.chemin)))
          .filter(Boolean));
      const { error } = await sb.rpc("supprimer_utilisateur", { p_utilisateur: p.id });
      b.disabled = false;
      if (error) return toast(messageErreur(error), "erreur");
      toast("Compte supprimé.");
      await rafraichir();
    };
  });
}

/** Fiche d'un compte existant : nom, classe, mot de passe */
function fiche(p) {
  if (!p) return;
  const corps = document.createElement("div");
  corps.className = "form-vertical";

  const fNom = champ({ label: "Nom et prénom", value: p.nom || "" });
  const ident = document.createElement("p");
  ident.className = "hint";
  ident.innerHTML = `Identifiant de connexion : <code>${esc(p.identifiant || "—")}</code> (non modifiable)`;
  const fClasse = choixClasse(p.classe);
  const fMdp = champ({
    label: "Nouveau mot de passe", type: "password", value: "",
    placeholder: "laisser vide pour ne pas changer",
    hint: "Au moins 6 caractères. L'apprenant ne peut pas le changer lui-même.",
  });
  corps.append(fNom, ident);
  if (p.role === "apprenant") corps.append(fClasse);
  corps.append(fMdp);

  ouvrirModale({
    titre: "Compte de " + (p.nom || p.identifiant),
    corps,
    onOk: async () => {
      const nom = fNom.ctrl.value.trim();
      if (!nom) { toast("Le nom ne peut pas être vide.", "erreur"); return false; }
      const mdp = fMdp.ctrl.value;
      if (mdp && mdp.length < 6) { toast("Le mot de passe doit faire au moins 6 caractères.", "erreur"); return false; }

      if (nom !== p.nom) {
        const { error } = await sb.rpc("renommer_compte", { p_utilisateur: p.id, p_nom: nom });
        if (error) throw error;
      }
      if (p.role === "apprenant" && fClasse.ctrl.value !== p.classe) {
        const { error } = await sb.rpc("changer_classe", { p_utilisateur: p.id, p_classe: fClasse.ctrl.value });
        if (error) throw error;
      }
      if (mdp) {
        const { error } = await sb.rpc("definir_mot_de_passe", { p_utilisateur: p.id, p_mdp: mdp });
        if (error) throw error;
      }
      toast(mdp ? "Compte mis à jour, nouveau mot de passe actif." : "Compte mis à jour.");
      await rafraichir();
    },
  });
}

/** Création d'un compte : le formateur choisit tout, y compris le mot de passe */
function formulaireNouvelApprenant() {
  const corps = document.createElement("div");
  corps.className = "form-vertical";

  const fNom = champ({ label: "Nom et prénom", placeholder: "Léa Martin" });
  const fIdent = champ({
    label: "Identifiant de connexion", placeholder: "lea.martin",
    hint: "Proposé automatiquement à partir du nom. Vous pouvez le modifier.",
  });
  const fClasse = choixClasse(S.filtres.eleves !== "*" ? S.filtres.eleves : (S.classes[0] || {}).code);
  const fMdp = champ({
    label: "Mot de passe", type: "text", placeholder: "au moins 6 caractères",
    hint: "Notez-le : c'est vous qui le communiquez à l'apprenant, et lui seul ne peut pas le changer.",
  });
  const cProf = caseACocher("Ce compte est un compte formateur", false);

  let identTouche = false;
  fIdent.ctrl.oninput = () => { identTouche = true; };
  fNom.ctrl.oninput = () => {
    if (!identTouche) fIdent.ctrl.value = identifiantDepuis(fNom.ctrl.value);
  };
  cProf.ctrl.onchange = () => { fClasse.hidden = cProf.ctrl.checked; };

  const suggerer = document.createElement("button");
  suggerer.type = "button";
  suggerer.className = "btn btn-ghost btn-sm";
  suggerer.textContent = "Proposer un mot de passe";
  suggerer.style.alignSelf = "flex-start";
  suggerer.onclick = () => {
    const mots = ["ampere", "ohm", "watt", "volt", "phase", "neutre", "relais", "capteur"];
    const m = mots[Math.floor(Math.random() * mots.length)];
    fMdp.ctrl.value = m + Math.floor(100 + Math.random() * 900);
  };

  corps.append(fNom, fIdent, fClasse, fMdp, suggerer, cProf);

  ouvrirModale({
    titre: "Nouvel apprenant",
    okLabel: "Créer le compte",
    corps,
    onOk: async () => {
      const nom = fNom.ctrl.value.trim();
      const identifiant = identifiantDepuis(fIdent.ctrl.value || nom);
      const mdp = fMdp.ctrl.value;
      const role = cProf.ctrl.checked ? "formateur" : "apprenant";

      if (!nom) { toast("Indiquez le nom et le prénom.", "erreur"); return false; }
      if (!identifiant) { toast("Identifiant invalide.", "erreur"); return false; }
      if (mdp.length < 6) { toast("Le mot de passe doit faire au moins 6 caractères.", "erreur"); return false; }
      if (S.profils.some((p) => p.identifiant === identifiant)) {
        toast("Cet identifiant est déjà utilisé.", "erreur"); return false;
      }

      const email = identifiant + "@" + DOMAINE;
      const { error: e1 } = await sb.rpc("declarer_compte", {
        p_email: email, p_identifiant: identifiant, p_nom: nom,
        p_role: role, p_classe: role === "apprenant" ? fClasse.ctrl.value : null,
      });
      if (e1) throw e1;

      // Client sans mémoire de session : votre propre connexion n'est pas touchée.
      const { data, error: e2 } = await avecDelai(
        sbCreation.auth.signUp({ email, password: mdp }), 25);
      if (e2) throw e2;
      try { await sbCreation.auth.signOut(); } catch (e) { /* sans importance */ }

      if (data && !data.session) {
        toast("Compte créé, mais Supabase demande une confirmation par email. Désactivez « Confirm email » pour que l'apprenant puisse se connecter.", "erreur");
      } else {
        toast(`Compte créé. Identifiant : ${identifiant}`);
      }
      await rafraichir();
    },
  });
}

$("#btn-nouvel-apprenant").onclick = () => formulaireNouvelApprenant();

/* ------------------------------------------------------------------ */
/* 17. Démarrage                                                        */
/* ------------------------------------------------------------------ */
async function demarrer() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) {
    $("#loader").hidden = true;
    $("#app").hidden = true;
    $("#gate").hidden = false;
    majFormulaireAuth();
    const neuf = await verifierAmorcage();
    if (!neuf) dessinerRapide();
    return;
  }
  S.user = session.user;
  $("#gate").hidden = true;
  $("#loader").hidden = false;

  try {
    let { data: profil, error } = await sb
      .from("profils").select("id,nom,role,identifiant,classe").eq("id", S.user.id).maybeSingle();
    if (error) throw error;
    if (!profil) {
      const { data: cree } = await sb.rpc("assurer_mon_profil");
      profil = cree || null;
    }
    if (!profil) throw new Error("Profil introuvable. Vérifiez que les scripts SQL ont bien été exécutés dans Supabase.");
    S.profil = profil;

    document.documentElement.dataset.role = profil.role;
    $("#avatar").textContent = initiales(profil.nom || profil.identifiant);
    $("#who-nom").textContent = profil.nom || profil.identifiant;
    $("#who-role").textContent = profil.role === "formateur"
      ? "Formateur"
      : "Apprenant · " + (profil.classe ? libelleClasse(profil.classe) : "sans classe");

    $$("#nav button[data-for]").forEach((b) => { b.hidden = b.dataset.for !== profil.role; });
    // « Accueil » ne dit rien à un apprenant : cet écran lui montre ce
    // qu'il a à faire et ce qu'il a rendu. C'est son cahier de textes.
    const accueil = $('#nav button[data-tab="accueil"] .label');
    if (accueil) accueil.textContent =
      profil.role === "apprenant" ? "Cahier de textes" : "Accueil";
    memoriserRapide(profil.identifiant, profil.nom, profil.role);

    await chargerTout();
    dessinerNavRubriques();
    $("#loader").hidden = true;
    $("#app").hidden = false;
    allerA("accueil");
    // Sur un téléphone, on ouvre le menu d'emblée : la barre de gauche
    // n'y est pas visible, et l'accueil n'est qu'un tableau de bord par
    // lequel il fallait passer avant de pouvoir choisir où aller.
    // Sur un écran large, la barre est déjà là en permanence.
    if (window.matchMedia("(max-width: 820px)").matches) ouvrirRail();
  } catch (e) {
    $("#loader").hidden = true;
    $("#gate").hidden = false;
    dessinerRapide();
    montrerMessageAuth(messageErreur(e), "erreur");
  }
}

sb.auth.onAuthStateChange((event) => {
  if (event === "SIGNED_OUT") location.reload();
});

demarrer();
