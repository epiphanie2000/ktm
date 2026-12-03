// Appels téléphoniques et WhatsApp via Twilio.
//
// Téléphone : Twilio appelle /twilio/voix à chaque appel entrant. On lit la
// réponse de l'agent avec <Say> et on écoute le client avec <Gather input="speech">
// (reconnaissance vocale en français). Chaque phrase du client revient sur
// /twilio/voix/reponse, jusqu'à la fin de l'appel.
//
// WhatsApp : Twilio appelle /twilio/whatsapp à chaque message reçu.
import express from 'express';
import twilio from 'twilio';
import { config, twilioActif } from '../config.js';
import { repondre, oublierConversation } from '../agent/agent.js';
import { envoyer } from '../services/notifications.js';

const { VoiceResponse, MessagingResponse } = twilio.twiml;
const VOIX = { language: 'fr-FR', voice: 'Polly.Lea-Neural' };

function verifierSignature(req, res, next) {
  if (!twilioActif || !config.twilio.verifierSignature) return next();
  const url = config.publicUrl + req.originalUrl;
  const ok = twilio.validateRequest(config.twilio.authToken, req.get('X-Twilio-Signature') || '', url, req.body);
  if (!ok) return res.status(403).send('Signature Twilio invalide');
  next();
}

function ecouter(vr, texte) {
  const gather = vr.gather({
    input: 'speech',
    language: 'fr-FR',
    speechTimeout: 'auto',
    action: '/twilio/voix/reponse',
    method: 'POST',
  });
  gather.say(VOIX, texte);
  // Si le client ne dit rien, on relance une fois puis on raccroche poliment.
  vr.redirect({ method: 'POST' }, '/twilio/voix/reponse?silence=1');
}

// Twilio n'attend que 15 secondes la réponse d'un webhook. Une réponse de
// l'agent peut prendre plus longtemps (plusieurs appels d'outils) : on la
// calcule en arrière-plan et on fait patienter l'appelant.
const enCours = new Map(); // CallSid -> { promesse, resultat, erreur }

function lancer(callSid, params) {
  const tache = { resultat: null, erreur: null };
  tache.promesse = repondre(params)
    .then((r) => (tache.resultat = r))
    .catch((e) => (tache.erreur = e));
  enCours.set(callSid, tache);
  return tache;
}

async function attendre(tache, ms) {
  await Promise.race([tache.promesse, new Promise((r) => setTimeout(r, ms))]);
}

/** Construit la TwiML : réponse prête -> on la lit ; sinon -> on fait patienter et on revient. */
async function suiteAppel(callSid, delaiMs = 8000) {
  const vr = new VoiceResponse();
  const tache = enCours.get(callSid);
  if (!tache) {
    ecouter(vr, 'Je vous écoute.');
    return vr;
  }
  await attendre(tache, delaiMs);
  if (tache.erreur) {
    enCours.delete(callSid);
    console.error('Erreur agent (appel) :', tache.erreur);
    vr.say(VOIX, 'Désolé, un problème technique est survenu. Un conseiller vous rappellera. Au revoir.');
    vr.hangup();
  } else if (tache.resultat !== null) {
    enCours.delete(callSid);
    ecouter(vr, tache.resultat);
  } else {
    vr.pause({ length: 1 });
    vr.redirect({ method: 'POST' }, '/twilio/voix/attente');
  }
  return vr;
}

export function routesTwilio() {
  const router = express.Router();
  router.use(express.urlencoded({ extended: false }));
  router.use(verifierSignature);

  router.post('/voix', async (req, res) => {
    lancer(req.body.CallSid, {
      conversationId: `appel:${req.body.CallSid}`,
      canal: 'telephone',
      telephone: req.body.From,
      message: "(Le client vient d'appeler. Salue-le et demande-lui en quoi tu peux l'aider.)",
    });
    const vr = await suiteAppel(req.body.CallSid);
    res.type('text/xml').send(vr.toString());
  });

  router.post('/voix/attente', async (req, res) => {
    const vr = await suiteAppel(req.body.CallSid);
    res.type('text/xml').send(vr.toString());
  });

  router.post('/voix/reponse', async (req, res) => {
    const parole = (req.body.SpeechResult || '').trim();

    if (!parole) {
      const vr = new VoiceResponse();
      if (req.query.silence === '1' && req.query.relance === '1') {
        vr.say(VOIX, "Je ne vous entends plus. N'hésitez pas à nous rappeler ou à nous écrire sur WhatsApp. Au revoir !");
        vr.hangup();
      } else {
        const gather = vr.gather({
          input: 'speech',
          language: 'fr-FR',
          speechTimeout: 'auto',
          action: '/twilio/voix/reponse',
          method: 'POST',
        });
        gather.say(VOIX, 'Êtes-vous toujours là ?');
        vr.redirect({ method: 'POST' }, '/twilio/voix/reponse?silence=1&relance=1');
      }
      return res.type('text/xml').send(vr.toString());
    }

    lancer(req.body.CallSid, {
      conversationId: `appel:${req.body.CallSid}`,
      canal: 'telephone',
      telephone: req.body.From,
      message: parole,
    });
    const vr = await suiteAppel(req.body.CallSid);
    res.type('text/xml').send(vr.toString());
  });

  // Twilio signale la fin de l'appel (à configurer comme « Status callback URL »).
  router.post('/voix/fin', (req, res) => {
    if (req.body.CallStatus === 'completed') {
      enCours.delete(req.body.CallSid);
      oublierConversation(`appel:${req.body.CallSid}`);
    }
    res.sendStatus(204);
  });

  // WhatsApp : on accuse réception tout de suite, puis la réponse de l'agent
  // part par l'API Twilio dès qu'elle est prête.
  router.post('/whatsapp', (req, res) => {
    const texte = (req.body.Body || '').trim();
    const numero = (req.body.From || '').replace(/^whatsapp:/, '');
    res.type('text/xml').send(new MessagingResponse().toString());

    traiterWhatsApp(numero, texte).catch((err) => console.error('Erreur agent (WhatsApp) :', err));
  });

  return router;
}

const filesWhatsApp = new Map(); // numéro -> promesse : un message à la fois par client

function traiterWhatsApp(numero, texte) {
  const precedent = filesWhatsApp.get(numero) || Promise.resolve();
  const suivant = precedent.then(async () => {
    if (!texte) {
      await envoyer(numero, 'Je ne lis que les messages texte pour le moment. Décrivez-moi votre besoin en quelques mots.');
      return;
    }
    if (/^(recommencer|reset|nouveau)$/i.test(texte)) oublierConversation(`whatsapp:${numero}`);
    try {
      const reponse = await repondre({ conversationId: `whatsapp:${numero}`, canal: 'whatsapp', telephone: numero, message: texte });
      await envoyer(numero, reponse);
    } catch (err) {
      console.error('Erreur agent (WhatsApp) :', err);
      await envoyer(numero, 'Désolé, un problème technique est survenu. Réessayez dans quelques minutes.');
    }
  });
  filesWhatsApp.set(numero, suivant);
  suivant.finally(() => {
    if (filesWhatsApp.get(numero) === suivant) filesWhatsApp.delete(numero);
  }).catch(() => {});
  return suivant;
}
