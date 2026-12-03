import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resetDbForTests, getDb } from '../src/db.js';
import { inscrire, definirDisponibilites, ajouterIndisponibilite, authentifier } from '../src/services/techniciens.js';
import * as planning from '../src/services/planning.js';
import { journal } from '../src/services/notifications.js';

// Lundi 7 décembre 2026, 8 h : référence fixe pour des tests reproductibles.
const MAINTENANT = '2026-12-07T08:00';
const semaine = [1, 2, 3, 4, 5].map((j) => ({ jour_semaine: j, debut: '08:00', fin: '18:00' }));

function tech(nom, telephone, zones, extra = {}) {
  return inscrire({ nom, telephone, metiers: ['Froid et climatisation'], zones, consentement: true, disponibilites: semaine, ...extra });
}

beforeEach(() => {
  resetDbForTests();
  journal.length = 0;
});

test('inscription : consentement obligatoire et zone vérifiée', () => {
  assert.throws(() => inscrire({ nom: 'Awa', telephone: '+2250700000001', metiers: ['Plomberie'], zones: ['Cocody'] }), /consentement/);
  assert.throws(() => inscrire({ nom: 'Awa', telephone: '+2250700000001', metiers: ['Plomberie'], zones: ['Paris'], consentement: true }), /Zone inconnue/);
  const { technicien, token } = tech('Awa', '+2250700000001', ['cocody']);
  assert.deepEqual(technicien.zones, ['Cocody']);
  assert.equal(authentifier(token).id, technicien.id);
  assert.equal(authentifier('mauvais'), null);
  assert.throws(() => tech('Awa bis', '+225 07 00 00 00 01', ['Cocody']), /déjà inscrit/);
});

test('créneaux : seulement dans le planning, la zone et hors absences', () => {
  const { technicien } = tech('Awa', '+2250700000001', ['Cocody']);
  tech('Bakary', '+2250700000002', ['Yopougon']);

  const r = planning.rechercherCreneaux({ metier: 'Froid et climatisation', zone: 'Cocody', du: '2026-12-07T00:00', au: '2026-12-07T23:59', maintenant: MAINTENANT });
  // 8 h + 1 h de délai -> premier créneau à 9 h ; dernier qui finit avant 18 h -> 16 h.
  assert.equal(r.creneaux[0].debut, '2026-12-07T09:00');
  assert.equal(r.creneaux.at(-1).debut, '2026-12-07T16:00');
  assert.ok(r.creneaux.every((c) => c.techniciens_libres === 1));

  // Le dimanche n'est pas travaillé.
  const dimanche = planning.rechercherCreneaux({ metier: 'Froid et climatisation', zone: 'Cocody', du: '2026-12-13T00:00', au: '2026-12-13T23:59', maintenant: MAINTENANT });
  assert.equal(dimanche.creneaux.length, 0);

  ajouterIndisponibilite(technicien.id, { debut: '2026-12-08T00:00', fin: '2026-12-08T23:59' });
  const absent = planning.rechercherCreneaux({ metier: 'Froid et climatisation', zone: 'Cocody', du: '2026-12-08T00:00', au: '2026-12-08T23:59', maintenant: MAINTENANT });
  assert.equal(absent.creneaux.length, 0);

  assert.throws(() => planning.rechercherCreneaux({ metier: 'Froid et climatisation', zone: 'Lyon', du: '2026-12-08T00:00', au: '2026-12-08T23:59' }), /Zone inconnue/);
});

test('réservation : technicien notifié, créneau bloqué, puis confirmation au client', async () => {
  const { technicien } = tech('Awa', '+2250700000001', ['Cocody']);
  const r = await planning.reserver({
    client_nom: 'Koffi',
    client_telephone: '+2250500000000',
    metier: 'Froid et climatisation',
    zone: 'Cocody',
    adresse: 'Riviera 2',
    description: 'Climatiseur qui coule',
    debut: '2026-12-07T10:00',
    maintenant: MAINTENANT,
  });
  assert.equal(r.statut, 'proposee');
  assert.match(journal[0].texte, /Nouvelle mission/);
  assert.equal(journal[0].a, '+2250700000001');

  // Le technicien a un seul créneau libre de moins (10 h et 11 h chevauchent 10 h-12 h, 9 h aussi).
  const apres = planning.rechercherCreneaux({ metier: 'Froid et climatisation', zone: 'Cocody', du: '2026-12-07T09:00', au: '2026-12-07T14:00', maintenant: MAINTENANT });
  assert.deepEqual(apres.creneaux.map((c) => c.debut), ['2026-12-07T12:00']);

  // Le numéro du client reste masqué tant que la mission n'est pas acceptée.
  assert.equal(planning.interventionsTechnicien(technicien.id)[0].client_telephone, null);

  await planning.repondreMission(technicien.id, r.reference, true);
  assert.match(journal.at(-1).texte, /confirmée.*Awa/);
  assert.equal(journal.at(-1).a, '+2250500000000');
  const vue = planning.interventionsClient('+2250500000000')[0];
  assert.equal(vue.technicien.nom, 'Awa');
});

test('refus : la mission passe au technicien suivant, puis en attente', async () => {
  const a = tech('Awa', '+2250700000001', ['Cocody'], { experience_ans: 10 }).technicien;
  const b = tech('Bakary', '+2250700000002', ['Cocody'], { experience_ans: 2 }).technicien;
  const r = await planning.reserver({
    client_nom: 'Koffi', client_telephone: '+2250500000000', metier: 'Froid et climatisation', zone: 'Cocody', adresse: '',
    description: 'Ne refroidit plus', debut: '2026-12-07T14:00', maintenant: MAINTENANT,
  });
  // Charge égale -> le plus expérimenté d'abord.
  assert.equal(planning.parReference(r.reference).technicien_id, a.id);

  await planning.repondreMission(a.id, r.reference, false);
  assert.equal(planning.parReference(r.reference).technicien_id, b.id);
  await assert.rejects(planning.repondreMission(a.id, r.reference, true), /introuvable/);

  await planning.repondreMission(b.id, r.reference, false);
  const i = planning.parReference(r.reference);
  assert.equal(i.statut, 'en_attente');
  assert.match(journal.at(-1).texte, /aucun technicien/);
});

test('relance : une proposition sans réponse expire', async () => {
  const a = tech('Awa', '+2250700000001', ['Cocody']).technicien;
  const b = tech('Bakary', '+2250700000002', ['Cocody']).technicien;
  const r = await planning.reserver({
    client_nom: 'Koffi', client_telephone: '+2250500000000', metier: 'Froid et climatisation', zone: 'Cocody', adresse: '',
    description: 'Bruit anormal', debut: '2026-12-07T14:00', maintenant: MAINTENANT,
  });
  const premier = planning.parReference(r.reference).technicien_id;
  getDb().prepare(`UPDATE interventions SET propose_le = datetime('now', '-2 hours')`).run();
  assert.equal(await planning.expirerPropositions(), 1);
  const second = planning.parReference(r.reference).technicien_id;
  assert.notEqual(second, premier);
  assert.ok([a.id, b.id].includes(second));
});

test('annulation et note réservées au bon numéro', async () => {
  const a = tech('Awa', '+2250700000001', ['Cocody']).technicien;
  const r = await planning.reserver({
    client_nom: 'Koffi', client_telephone: '+2250500000000', metier: 'Froid et climatisation', zone: 'Cocody', adresse: '',
    description: 'Fuite de gaz réfrigérant', debut: '2026-12-07T14:00', maintenant: MAINTENANT,
  });
  await assert.rejects(planning.annuler(r.reference, '+2250599999999'), /introuvable/);
  await planning.repondreMission(a.id, r.reference, true);
  await planning.terminer(a.id, r.reference);
  assert.throws(() => planning.noter(r.reference, '+2250599999999', 5), /introuvable/);
  planning.noter(r.reference, '+2250500000000', 4);
  assert.throws(() => planning.noter(r.reference, '+2250500000000', 5), /déjà notée/);
  assert.equal(getDb().prepare('SELECT note_moyenne FROM techniciens WHERE id = ?').get(a.id).note_moyenne, 4);
});

test('planning : heures invalides refusées', () => {
  const { technicien } = tech('Awa', '+2250700000001', ['Cocody']);
  assert.throws(() => definirDisponibilites(technicien.id, [{ jour_semaine: 1, debut: '18:00', fin: '08:00' }]), /fin/);
  assert.throws(() => definirDisponibilites(technicien.id, [{ jour_semaine: 9, debut: '08:00', fin: '18:00' }]), /Jour/);
});

test('métiers : seuls les techniciens du bon métier sont proposés', async () => {
  tech('Awa', '+2250700000001', ['Cocody']); // froid et climatisation
  const plombier = inscrire({
    nom: 'Moussa', telephone: '+2250700000009', metiers: ['plomberie'], zones: ['Cocody'],
    consentement: true, disponibilites: semaine,
  }).technicien;
  assert.deepEqual(plombier.metiers, ['Plomberie']);
  assert.throws(
    () => inscrire({ nom: 'Xavier', telephone: '+2250700000010', metiers: ['Astrologie'], zones: ['Cocody'], consentement: true }),
    /Métier inconnu/,
  );
  const r = planning.rechercherCreneaux({ metier: 'Plomberie', zone: 'Cocody', du: '2026-12-07T09:00', au: '2026-12-07T12:00', maintenant: MAINTENANT });
  assert.equal(r.techniciens_du_metier_dans_la_zone, 1);
  const resa = await planning.reserver({
    client_nom: 'Koffi', client_telephone: '+2250500000000', metier: 'Plomberie', zone: 'Cocody', adresse: '',
    description: 'Fuite sous l\'évier', debut: '2026-12-07T10:00', maintenant: MAINTENANT,
  });
  assert.equal(planning.parReference(resa.reference).technicien_id, plombier.id);
  assert.match(journal.at(-1).texte, /Plomberie/);
  assert.equal(
    planning.rechercherCreneaux({ metier: 'Serrurerie', zone: 'Cocody', du: '2026-12-07T09:00', au: '2026-12-07T18:00', maintenant: MAINTENANT }).creneaux.length,
    0,
  );
});
