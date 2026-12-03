import { createHash, randomBytes } from 'node:crypto';
import { getDb, transaction } from '../db.js';
import { config } from '../config.js';
import { estHeure, estDateLocale, minutesDuJour } from './temps.js';

export class ErreurValidation extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

const hash = (token) => createHash('sha256').update(token).digest('hex');

function sansAccents(s) {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

/** Retrouve une zone de la liste officielle, sans tenir compte des accents ni des majuscules. */
export function normaliserZone(zone) {
  if (!zone) return null;
  const cible = sansAccents(String(zone));
  return config.zones.find((z) => sansAccents(z) === cible) || null;
}

/** Retrouve un métier de la liste officielle (accents et majuscules ignorés). */
export function normaliserMetier(metier) {
  if (!metier) return null;
  const cible = sansAccents(String(metier));
  return config.metiers.find((m) => sansAccents(m) === cible) || null;
}

function verifierMetiers(liste) {
  const metiers = (liste || []).map((m) => {
    const n = normaliserMetier(m);
    if (!n) throw new ErreurValidation(`Métier inconnu : « ${m} ». Métiers possibles : ${config.metiers.join(', ')}`);
    return n;
  });
  if (metiers.length === 0) throw new ErreurValidation('Choisissez au moins un métier.');
  return [...new Set(metiers)];
}

export function normaliserTelephone(tel) {
  const brut = String(tel || '').replace(/^whatsapp:/, '').replace(/[\s.\-()]/g, '');
  if (!/^\+?\d{8,15}$/.test(brut)) throw new ErreurValidation(`Numéro de téléphone invalide : « ${tel} »`);
  return brut;
}

function publier(t) {
  if (!t) return null;
  const { token_hash, ...reste } = t;
  return { ...reste, metiers: JSON.parse(t.metiers), zones: JSON.parse(t.zones), consentement: !!t.consentement, actif: !!t.actif };
}

export function inscrire(donnees) {
  const nom = String(donnees.nom || '').trim();
  if (nom.length < 2) throw new ErreurValidation('Le nom est obligatoire.');
  const telephone = normaliserTelephone(donnees.telephone);
  const whatsapp = donnees.whatsapp ? normaliserTelephone(donnees.whatsapp) : telephone;
  const metiers = verifierMetiers(donnees.metiers);
  const zones = (donnees.zones || []).map((z) => {
    const n = normaliserZone(z);
    if (!n) throw new ErreurValidation(`Zone inconnue : « ${z} ». Zones possibles : ${config.zones.join(', ')}`);
    return n;
  });
  if (zones.length === 0) throw new ErreurValidation('Choisissez au moins une zone d\'intervention.');
  if (donnees.consentement !== true) {
    throw new ErreurValidation(
      'Le consentement est obligatoire : il autorise la plateforme à transmettre votre nom et votre numéro aux clients.',
    );
  }

  const token = randomBytes(18).toString('base64url');
  const db = getDb();
  const existe = db.prepare('SELECT id FROM techniciens WHERE telephone = ?').get(telephone);
  if (existe) throw new ErreurValidation('Ce numéro est déjà inscrit.');

  const res = db
    .prepare(
      `INSERT INTO techniciens (nom, telephone, whatsapp, metiers, zones, competences, experience_ans, tarif_deplacement, source, consentement, token_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    )
    .run(
      nom,
      telephone,
      whatsapp,
      JSON.stringify(metiers),
      JSON.stringify([...new Set(zones)]),
      String(donnees.competences || '').slice(0, 500),
      Math.max(0, Number(donnees.experience_ans) || 0),
      donnees.tarif_deplacement ? Number(donnees.tarif_deplacement) : null,
      donnees.source ? String(donnees.source).slice(0, 200) : null,
      hash(token),
    );

  const id = Number(res.lastInsertRowid);
  if (Array.isArray(donnees.disponibilites) && donnees.disponibilites.length) {
    definirDisponibilites(id, donnees.disponibilites);
  }
  return { technicien: profil(id), token };
}

export function authentifier(token) {
  if (!token) return null;
  const t = getDb().prepare('SELECT * FROM techniciens WHERE token_hash = ?').get(hash(token));
  return t ? publier(t) : null;
}

export function profil(id) {
  const db = getDb();
  const t = publier(db.prepare('SELECT * FROM techniciens WHERE id = ?').get(id));
  if (!t) return null;
  t.disponibilites = db
    .prepare('SELECT jour_semaine, debut, fin FROM disponibilites WHERE technicien_id = ? ORDER BY jour_semaine, debut')
    .all(id);
  t.indisponibilites = db
    .prepare('SELECT id, debut, fin, motif FROM indisponibilites WHERE technicien_id = ? ORDER BY debut')
    .all(id);
  return t;
}

export function mettreAJour(id, donnees) {
  const champs = [];
  const valeurs = [];
  if (donnees.zones) {
    const zones = donnees.zones.map((z) => {
      const n = normaliserZone(z);
      if (!n) throw new ErreurValidation(`Zone inconnue : « ${z} »`);
      return n;
    });
    if (!zones.length) throw new ErreurValidation('Au moins une zone est nécessaire.');
    champs.push('zones = ?');
    valeurs.push(JSON.stringify([...new Set(zones)]));
  }
  if (donnees.metiers) {
    champs.push('metiers = ?');
    valeurs.push(JSON.stringify(verifierMetiers(donnees.metiers)));
  }
  if (typeof donnees.competences === 'string') {
    champs.push('competences = ?');
    valeurs.push(donnees.competences.slice(0, 500));
  }
  if (typeof donnees.actif === 'boolean') {
    champs.push('actif = ?');
    valeurs.push(donnees.actif ? 1 : 0);
  }
  if (donnees.tarif_deplacement !== undefined) {
    champs.push('tarif_deplacement = ?');
    valeurs.push(donnees.tarif_deplacement === null ? null : Number(donnees.tarif_deplacement));
  }
  if (champs.length) {
    getDb().prepare(`UPDATE techniciens SET ${champs.join(', ')} WHERE id = ?`).run(...valeurs, id);
  }
  return profil(id);
}

/** Remplace le planning hebdomadaire : [{ jour_semaine: 1, debut: "08:00", fin: "17:00" }, …] */
export function definirDisponibilites(id, creneaux) {
  for (const c of creneaux) {
    const jour = Number(c.jour_semaine);
    if (!Number.isInteger(jour) || jour < 0 || jour > 6) throw new ErreurValidation('Jour de semaine invalide (0 à 6).');
    if (!estHeure(c.debut) || !estHeure(c.fin)) throw new ErreurValidation('Heures au format HH:MM attendues.');
    if (minutesDuJour(c.fin) <= minutesDuJour(c.debut)) throw new ErreurValidation('L\'heure de fin doit suivre l\'heure de début.');
  }
  transaction((db) => {
    db.prepare('DELETE FROM disponibilites WHERE technicien_id = ?').run(id);
    const ins = db.prepare('INSERT INTO disponibilites (technicien_id, jour_semaine, debut, fin) VALUES (?, ?, ?, ?)');
    for (const c of creneaux) ins.run(id, Number(c.jour_semaine), c.debut, c.fin);
  });
  return profil(id);
}

export function ajouterIndisponibilite(id, { debut, fin, motif }) {
  if (!estDateLocale(debut) || !estDateLocale(fin) || fin <= debut) {
    throw new ErreurValidation('Période invalide (format AAAA-MM-JJTHH:MM, fin après début).');
  }
  getDb()
    .prepare('INSERT INTO indisponibilites (technicien_id, debut, fin, motif) VALUES (?, ?, ?, ?)')
    .run(id, debut, fin, motif ? String(motif).slice(0, 200) : null);
  return profil(id);
}

export function supprimerIndisponibilite(id, indispoId) {
  getDb().prepare('DELETE FROM indisponibilites WHERE id = ? AND technicien_id = ?').run(indispoId, id);
  return profil(id);
}

export function lister() {
  return getDb()
    .prepare('SELECT * FROM techniciens ORDER BY cree_le DESC')
    .all()
    .map(publier);
}
