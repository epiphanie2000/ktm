// Cœur de la mise en relation, « à la Yango » : le client donne sa zone et la
// période qui lui convient, la plateforme choisit un technicien libre, lui
// propose la mission, et passe au suivant s'il refuse ou ne répond pas.
import { randomBytes } from 'node:crypto';
import { getDb, transaction } from '../db.js';
import { config } from '../config.js';
import { envoyer } from './notifications.js';
import { ErreurValidation, normaliserZone, normaliserMetier, normaliserTelephone } from './techniciens.js';
import {
  ajouterMinutes,
  estDateLocale,
  jourSemaine,
  libelle,
  maintenantLocal,
  minutesDuJour,
  versMs,
} from './temps.js';

const PAS_MINUTES = 60; // les créneaux proposés commencent à l'heure pile

function techniciensDisponibles(db, metier, zone) {
  return db
    .prepare('SELECT * FROM techniciens WHERE actif = 1 AND consentement = 1')
    .all()
    .filter((t) => JSON.parse(t.metiers).includes(metier) && JSON.parse(t.zones).includes(zone));
}

function estLibre(db, technicienId, debut, fin) {
  const jour = jourSemaine(debut);
  const mDebut = minutesDuJour(debut.slice(11));
  const mFin = mDebut + (versMs(fin) - versMs(debut)) / 60_000;
  if (fin.slice(0, 10) !== debut.slice(0, 10)) return false; // pas d'intervention à cheval sur minuit

  const dansPlanning = db
    .prepare('SELECT debut, fin FROM disponibilites WHERE technicien_id = ? AND jour_semaine = ?')
    .all(technicienId, jour)
    .some((d) => minutesDuJour(d.debut) <= mDebut && mFin <= minutesDuJour(d.fin));
  if (!dansPlanning) return false;

  const absent = db
    .prepare('SELECT debut, fin FROM indisponibilites WHERE technicien_id = ? AND debut < ? AND fin > ?')
    .all(technicienId, fin, debut);
  if (absent.length) return false;

  const occupe = db
    .prepare(
      `SELECT debut, fin FROM interventions
       WHERE technicien_id = ? AND statut IN ('proposee','confirmee') AND debut < ? AND fin > ?`,
    )
    .all(technicienId, fin, debut);
  return occupe.length === 0;
}

function verifierZone(zone) {
  const z = normaliserZone(zone);
  if (!z) throw new ErreurValidation(`Zone inconnue : « ${zone} ». Zones desservies : ${config.zones.join(', ')}.`);
  return z;
}

function verifierMetier(metier) {
  const m = normaliserMetier(metier);
  if (!m) throw new ErreurValidation(`Métier inconnu : « ${metier} ». Métiers proposés : ${config.metiers.join(', ')}.`);
  return m;
}

/**
 * Créneaux disponibles pour un métier dans une zone, entre deux dates (heure locale).
 * Renvoie au plus `max` créneaux, triés par date, avec le nombre de techniciens libres.
 */
export function rechercherCreneaux({ metier, zone, du, au, max = 12, maintenant = maintenantLocal() }) {
  const m = verifierMetier(metier);
  const z = verifierZone(zone);
  if (!estDateLocale(du) || !estDateLocale(au) || au <= du) {
    throw new ErreurValidation('Période invalide : dates au format AAAA-MM-JJTHH:MM, fin après début.');
  }
  if (versMs(au) - versMs(du) > 31 * 24 * 3600_000) throw new ErreurValidation('Période limitée à 31 jours.');

  const db = getDb();
  const techs = techniciensDisponibles(db, m, z);
  const duree = config.dureeInterventionMinutes;
  // On ne propose pas un créneau qui commence dans moins d'une heure (temps de trajet).
  const auPlusTot = ajouterMinutes(maintenant, 60);

  const creneaux = [];
  let curseur = du > auPlusTot ? du : auPlusTot;
  // Aligner sur l'heure pile suivante.
  const minutes = Number(curseur.slice(14, 16));
  if (minutes !== 0) curseur = ajouterMinutes(curseur, 60 - minutes);

  while (curseur < au && creneaux.length < max) {
    const fin = ajouterMinutes(curseur, duree);
    if (fin <= au) {
      const libres = techs.filter((t) => estLibre(db, t.id, curseur, fin));
      if (libres.length) {
        creneaux.push({ debut: curseur, fin, libelle: libelle(curseur), techniciens_libres: libres.length });
      }
    }
    curseur = ajouterMinutes(curseur, PAS_MINUTES);
  }
  return { metier: m, zone: z, techniciens_du_metier_dans_la_zone: techs.length, creneaux };
}

/** Choisit le technicien : le moins chargé dans la semaine, puis le mieux noté, puis le plus expérimenté. */
function choisirTechnicien(db, metier, zone, debut, fin, exclus = []) {
  const semaineDebut = ajouterMinutes(debut, -7 * 24 * 60);
  const semaineFin = ajouterMinutes(debut, 7 * 24 * 60);
  const charge = db.prepare(
    `SELECT COUNT(*) AS n FROM interventions WHERE technicien_id = ? AND statut IN ('proposee','confirmee','terminee')
     AND debut BETWEEN ? AND ?`,
  );
  return techniciensDisponibles(db, metier, zone)
    .filter((t) => !exclus.includes(t.id) && estLibre(db, t.id, debut, fin))
    .map((t) => ({ t, charge: charge.get(t.id, semaineDebut, semaineFin).n }))
    .sort(
      (a, b) =>
        a.charge - b.charge ||
        (b.t.note_moyenne ?? 0) - (a.t.note_moyenne ?? 0) ||
        b.t.experience_ans - a.t.experience_ans,
    )[0]?.t;
}

function nouvelleReference() {
  return 'INT-' + randomBytes(3).toString('hex').toUpperCase();
}

function messagePourTechnicien(i) {
  return (
    `${config.nomService} — Nouvelle mission ${i.reference} (${i.metier})\n` +
    `${libelle(i.debut)} à ${i.zone}${i.adresse ? ` (${i.adresse})` : ''}\n` +
    `Problème : ${i.description}${i.urgence ? ' — URGENT' : ''}\n` +
    `Acceptez ou refusez dans les ${config.delaiAcceptationMinutes} min : ${config.publicUrl}/technicien.html`
  );
}

async function proposer(intervention, technicien) {
  await envoyer(technicien.whatsapp || technicien.telephone, messagePourTechnicien(intervention));
}

/** Réserve une intervention et la propose au meilleur technicien libre. */
export async function reserver({
  client_nom,
  client_telephone,
  metier,
  zone,
  adresse,
  description,
  debut,
  urgence = false,
  canal = 'app',
  maintenant = maintenantLocal(),
}) {
  const m = verifierMetier(metier);
  const z = verifierZone(zone);
  const telephone = normaliserTelephone(client_telephone);
  if (!client_nom || String(client_nom).trim().length < 2) throw new ErreurValidation('Nom du client manquant.');
  if (!description || String(description).trim().length < 3) throw new ErreurValidation('Description du problème manquante.');
  if (!estDateLocale(debut)) throw new ErreurValidation('Heure de début invalide (AAAA-MM-JJTHH:MM).');
  if (debut < maintenant) throw new ErreurValidation('Ce créneau est déjà passé.');
  const fin = ajouterMinutes(debut, config.dureeInterventionMinutes);

  const { intervention, technicien } = transaction((db) => {
    const technicien = choisirTechnicien(db, m, z, debut, fin);
    const reference = nouvelleReference();
    db.prepare(
      `INSERT INTO interventions (reference, technicien_id, client_nom, client_telephone, metier, zone, adresse, description, urgence, debut, fin, statut, canal, propose_le)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    ).run(
      reference,
      technicien?.id ?? null,
      String(client_nom).trim(),
      telephone,
      m,
      z,
      adresse ? String(adresse).trim() : null,
      String(description).trim(),
      urgence ? 1 : 0,
      debut,
      fin,
      technicien ? 'proposee' : 'en_attente',
      canal,
    );
    return { intervention: parReference(reference), technicien };
  });

  if (technicien) await proposer(intervention, technicien);
  return {
    reference: intervention.reference,
    statut: intervention.statut,
    creneau: libelle(debut),
    message: technicien
      ? 'Un technicien a été trouvé. Il doit confirmer ; le client recevra son nom et son numéro par message dès sa confirmation.'
      : 'Aucun technicien n\'est libre sur ce créneau. La demande est enregistrée et l\'équipe rappellera le client.',
  };
}

export function parReference(reference) {
  return getDb().prepare('SELECT * FROM interventions WHERE reference = ?').get(String(reference).toUpperCase().trim());
}

/** Passe la mission au technicien suivant (après un refus ou une absence de réponse). */
async function reattribuer(intervention, technicienSortant) {
  const db = getDb();
  const refus = JSON.parse(intervention.refus);
  if (technicienSortant && !refus.includes(technicienSortant)) refus.push(technicienSortant);

  const suivant = transaction((d) => {
    const t = choisirTechnicien(d, intervention.metier, intervention.zone, intervention.debut, intervention.fin, refus);
    d.prepare(
      `UPDATE interventions SET technicien_id = ?, statut = ?, refus = ?, propose_le = datetime('now') WHERE id = ?`,
    ).run(t?.id ?? null, t ? 'proposee' : 'en_attente', JSON.stringify(refus), intervention.id);
    return t;
  });

  const maj = db.prepare('SELECT * FROM interventions WHERE id = ?').get(intervention.id);
  if (suivant) {
    await proposer(maj, suivant);
  } else {
    await envoyer(
      maj.client_telephone,
      `${config.nomService} : désolé, aucun technicien n'est disponible pour votre demande ${maj.reference} du ${libelle(maj.debut)}. ` +
        'Notre équipe vous rappelle rapidement pour trouver un autre créneau.',
    );
  }
  return maj;
}

/** Le technicien accepte ou refuse une mission qui lui est proposée. */
export async function repondreMission(technicienId, reference, accepter) {
  const i = parReference(reference);
  if (!i || i.technicien_id !== technicienId) throw new ErreurValidation('Mission introuvable.');
  if (i.statut !== 'proposee') throw new ErreurValidation(`Cette mission est déjà « ${i.statut} ».`);

  if (!accepter) return reattribuer(i, technicienId);

  getDb().prepare(`UPDATE interventions SET statut = 'confirmee' WHERE id = ?`).run(i.id);
  const t = getDb().prepare('SELECT nom, telephone FROM techniciens WHERE id = ?').get(technicienId);
  await envoyer(
    i.client_telephone,
    `${config.nomService} : votre intervention ${i.reference} est confirmée pour ${libelle(i.debut)}. ` +
      `Votre technicien : ${t.nom}, ${t.telephone}.`,
  );
  return parReference(reference);
}

/** Relance automatique : une proposition restée sans réponse passe au technicien suivant. */
export async function expirerPropositions() {
  const expirees = getDb()
    .prepare(
      `SELECT * FROM interventions WHERE statut = 'proposee'
       AND propose_le <= datetime('now', ?)`,
    )
    .all(`-${config.delaiAcceptationMinutes} minutes`);
  for (const i of expirees) await reattribuer(i, i.technicien_id);
  return expirees.length;
}

export async function terminer(technicienId, reference) {
  const i = parReference(reference);
  if (!i || i.technicien_id !== technicienId || i.statut !== 'confirmee') throw new ErreurValidation('Mission introuvable ou non confirmée.');
  getDb().prepare(`UPDATE interventions SET statut = 'terminee' WHERE id = ?`).run(i.id);
  await envoyer(
    i.client_telephone,
    `${config.nomService} : merci ! Comment s'est passée l'intervention ${i.reference} ? Notez le technicien de 1 à 5 en répondant à ce message.`,
  );
  return parReference(reference);
}

export function noter(reference, telephone, note) {
  const i = parReference(reference);
  const n = Math.round(Number(note));
  if (!i || i.client_telephone !== normaliserTelephone(telephone)) throw new ErreurValidation('Intervention introuvable pour ce numéro.');
  if (i.statut !== 'terminee') throw new ErreurValidation('On ne peut noter qu\'une intervention terminée.');
  if (!(n >= 1 && n <= 5)) throw new ErreurValidation('La note va de 1 à 5.');
  if (i.note_client) throw new ErreurValidation('Cette intervention est déjà notée.');
  transaction((db) => {
    db.prepare('UPDATE interventions SET note_client = ? WHERE id = ?').run(n, i.id);
    db.prepare(
      `UPDATE techniciens SET note_moyenne = (COALESCE(note_moyenne, 0) * nb_avis + ?) / (nb_avis + 1), nb_avis = nb_avis + 1 WHERE id = ?`,
    ).run(n, i.technicien_id);
  });
  return { reference: i.reference, note: n };
}

export async function annuler(reference, telephone) {
  const i = parReference(reference);
  if (!i || i.client_telephone !== normaliserTelephone(telephone)) throw new ErreurValidation('Intervention introuvable pour ce numéro.');
  if (!['proposee', 'confirmee', 'en_attente'].includes(i.statut)) throw new ErreurValidation(`Impossible d'annuler : statut « ${i.statut} ».`);
  getDb().prepare(`UPDATE interventions SET statut = 'annulee' WHERE id = ?`).run(i.id);
  if (i.technicien_id) {
    const t = getDb().prepare('SELECT telephone, whatsapp FROM techniciens WHERE id = ?').get(i.technicien_id);
    await envoyer(t.whatsapp || t.telephone, `${config.nomService} : la mission ${i.reference} du ${libelle(i.debut)} est annulée par le client.`);
  }
  return { reference: i.reference, statut: 'annulee' };
}

/** Vue d'une intervention pour le client : le contact du technicien n'apparaît qu'une fois confirmé. */
export function vueClient(i) {
  const t =
    i.technicien_id && i.statut === 'confirmee'
      ? getDb().prepare('SELECT nom, telephone, note_moyenne FROM techniciens WHERE id = ?').get(i.technicien_id)
      : null;
  return {
    reference: i.reference,
    statut: i.statut,
    creneau: libelle(i.debut),
    debut: i.debut,
    metier: i.metier,
    zone: i.zone,
    adresse: i.adresse,
    description: i.description,
    technicien: t ? { nom: t.nom, telephone: t.telephone, note: t.note_moyenne } : null,
  };
}

export function interventionsClient(telephone) {
  return getDb()
    .prepare('SELECT * FROM interventions WHERE client_telephone = ? ORDER BY debut DESC LIMIT 20')
    .all(normaliserTelephone(telephone))
    .map(vueClient);
}

export function interventionsTechnicien(technicienId) {
  return getDb()
    .prepare(
      `SELECT reference, client_nom, client_telephone, metier, zone, adresse, description, urgence, debut, fin, statut
       FROM interventions WHERE technicien_id = ? AND statut != 'annulee' ORDER BY debut`,
    )
    .all(technicienId)
    .map((i) => ({
      ...i,
      urgence: !!i.urgence,
      creneau: libelle(i.debut),
      // Le numéro du client n'est communiqué qu'après acceptation de la mission.
      client_telephone: i.statut === 'proposee' ? null : i.client_telephone,
    }));
}

export function toutesInterventions() {
  return getDb().prepare('SELECT * FROM interventions ORDER BY debut DESC LIMIT 200').all();
}

