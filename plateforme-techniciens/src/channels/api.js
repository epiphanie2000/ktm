// API JSON utilisée par l'application mobile (clients et techniciens).
import express from 'express';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { repondre, oublierConversation } from '../agent/agent.js';
import * as techniciens from '../services/techniciens.js';
import * as planning from '../services/planning.js';

const enveloppe = (fn) => async (req, res, next) => {
  try {
    await fn(req, res, next);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ erreur: err.message });
    next(err);
  }
};

function technicienConnecte(req, res, next) {
  const token = (req.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const t = techniciens.authentifier(token);
  if (!t) return res.status(401).json({ erreur: 'Code d\'accès invalide.' });
  req.technicien = t;
  next();
}

function admin(req, res, next) {
  const token = (req.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!config.adminToken || token !== config.adminToken) return res.status(401).json({ erreur: 'Accès refusé.' });
  next();
}

export function routesApi() {
  const r = express.Router();
  r.use(express.json({ limit: '50kb' }));

  r.get('/config', (req, res) => {
    res.json({
      nomService: config.nomService,
      metiers: config.metiers,
      ville: config.ville,
      zones: config.zones,
      dureeInterventionMinutes: config.dureeInterventionMinutes,
    });
  });

  // ---- Client : discussion avec l'agent IA ----
  r.post(
    '/chat',
    enveloppe(async (req, res) => {
      const message = String(req.body.message || '').trim().slice(0, 2000);
      if (!message) return res.status(400).json({ erreur: 'Message vide.' });
      // Identifiant de session aléatoire généré par l'appli : on n'accepte pas d'identifiant arbitraire
      // pour ne pas permettre de lire la conversation d'un autre canal.
      let session = String(req.body.session || '');
      if (!/^[0-9a-f-]{36}$/.test(session)) session = randomUUID();
      const reponse = await repondre({ conversationId: `app:${session}`, canal: 'app', message });
      res.json({ session, reponse });
    }),
  );

  r.delete('/chat/:session', (req, res) => {
    if (/^[0-9a-f-]{36}$/.test(req.params.session)) oublierConversation(`app:${req.params.session}`);
    res.sendStatus(204);
  });

  // ---- Technicien : inscription et espace personnel ----
  r.post(
    '/techniciens',
    enveloppe(async (req, res) => {
      const { technicien, token } = techniciens.inscrire(req.body);
      res.status(201).json({ technicien, token });
    }),
  );

  r.get('/moi', technicienConnecte, (req, res) => res.json(techniciens.profil(req.technicien.id)));

  r.patch(
    '/moi',
    technicienConnecte,
    enveloppe(async (req, res) => res.json(techniciens.mettreAJour(req.technicien.id, req.body))),
  );

  r.put(
    '/moi/disponibilites',
    technicienConnecte,
    enveloppe(async (req, res) => res.json(techniciens.definirDisponibilites(req.technicien.id, req.body.disponibilites || []))),
  );

  r.post(
    '/moi/absences',
    technicienConnecte,
    enveloppe(async (req, res) => res.json(techniciens.ajouterIndisponibilite(req.technicien.id, req.body))),
  );

  r.delete(
    '/moi/absences/:id',
    technicienConnecte,
    enveloppe(async (req, res) => res.json(techniciens.supprimerIndisponibilite(req.technicien.id, Number(req.params.id)))),
  );

  r.get('/moi/missions', technicienConnecte, (req, res) => res.json(planning.interventionsTechnicien(req.technicien.id)));

  r.post(
    '/moi/missions/:ref/accepter',
    technicienConnecte,
    enveloppe(async (req, res) => res.json(await planning.repondreMission(req.technicien.id, req.params.ref, true))),
  );
  r.post(
    '/moi/missions/:ref/refuser',
    technicienConnecte,
    enveloppe(async (req, res) => {
      await planning.repondreMission(req.technicien.id, req.params.ref, false);
      res.json({ ok: true });
    }),
  );
  r.post(
    '/moi/missions/:ref/terminer',
    technicienConnecte,
    enveloppe(async (req, res) => res.json(await planning.terminer(req.technicien.id, req.params.ref))),
  );

  // ---- Administration (jeton ADMIN_TOKEN) ----
  r.get('/admin/techniciens', admin, (req, res) => res.json(techniciens.lister()));
  r.get('/admin/interventions', admin, (req, res) => res.json(planning.toutesInterventions()));
  r.patch(
    '/admin/techniciens/:id',
    admin,
    enveloppe(async (req, res) => res.json(techniciens.mettreAJour(Number(req.params.id), { actif: req.body.actif }))),
  );

  return r;
}
