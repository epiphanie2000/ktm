import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { config, metaActif, twilioActif } from './config.js';
import { getDb } from './db.js';
import { routesApi } from './channels/api.js';
import { routesTwilio } from './channels/twilio.js';
import { routesMeta } from './channels/meta-whatsapp.js';
import { expirerPropositions } from './services/planning.js';

const ici = dirname(fileURLToPath(import.meta.url));

export function creerApplication() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  app.use('/api', routesApi());
  app.use('/twilio', routesTwilio());
  app.use('/meta', routesMeta());
  app.use(express.static(join(ici, '..', 'public')));
  app.get('/sante', (req, res) => res.json({ ok: true }));

  app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).json({ erreur: 'Erreur interne.' });
  });
  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  getDb();
  creerApplication().listen(config.port, () => {
    console.log(`${config.nomService} (${config.metiers.length} métiers, ${config.ville}) démarré sur ${config.publicUrl}`);
    if (!metaActif && !twilioActif) console.log('Ni WhatsApp (Meta) ni Twilio configuré : les notifications s\'affichent dans la console.');
    if (!process.env.ANTHROPIC_API_KEY) console.log('ANTHROPIC_API_KEY absent : l\'agent IA ne pourra pas répondre.');
  });
  // Toutes les minutes : les missions sans réponse passent au technicien suivant.
  setInterval(() => expirerPropositions().catch((e) => console.error('Relance :', e)), 60_000);
}
