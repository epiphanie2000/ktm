// WhatsApp Business via l'API officielle de Meta (Cloud API).
// Adapté au Cameroun : on peut y enregistrer un numéro camerounais (+237).
//
// Dans le tableau de bord Meta for Developers → WhatsApp → Configuration :
//   URL de rappel : https://votre-domaine.com/meta/whatsapp
//   Jeton de vérification : la valeur de META_VERIFY_TOKEN
//   Champ abonné : messages
import express from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';
import { traiterWhatsApp } from './whatsapp-commun.js';

// Meta peut renvoyer plusieurs fois le même message : on ignore les doublons.
const dejaVus = new Set();
function nouveau(id) {
  if (dejaVus.has(id)) return false;
  dejaVus.add(id);
  if (dejaVus.size > 5000) dejaVus.delete(dejaVus.values().next().value);
  return true;
}

export function signatureValide(corpsBrut, entete, secret) {
  if (!secret || !entete?.startsWith('sha256=')) return false;
  const attendu = Buffer.from(createHmac('sha256', secret).update(corpsBrut).digest('hex'));
  const recu = Buffer.from(entete.slice(7));
  return attendu.length === recu.length && timingSafeEqual(attendu, recu);
}

export function routesMeta() {
  const r = express.Router();

  // Vérification de l'URL par Meta lors de la configuration du webhook.
  r.get('/whatsapp', (req, res) => {
    const ok =
      config.meta.verifyToken &&
      req.query['hub.mode'] === 'subscribe' &&
      req.query['hub.verify_token'] === config.meta.verifyToken;
    if (!ok) return res.sendStatus(403);
    res.type('text/plain').send(String(req.query['hub.challenge'] ?? ''));
  });

  r.post('/whatsapp', express.raw({ type: 'application/json', limit: '1mb' }), (req, res) => {
    if (!signatureValide(req.body, req.get('X-Hub-Signature-256'), config.meta.appSecret)) {
      return res.sendStatus(403);
    }
    // Répondre tout de suite à Meta ; l'agent répond ensuite par l'API.
    res.sendStatus(200);

    let donnees;
    try {
      donnees = JSON.parse(req.body.toString('utf8'));
    } catch {
      return;
    }
    for (const entree of donnees.entry ?? []) {
      for (const changement of entree.changes ?? []) {
        for (const message of changement.value?.messages ?? []) {
          if (!nouveau(message.id)) continue;
          const numero = `+${message.from}`;
          const texte =
            message.type === 'text'
              ? message.text?.body?.trim() ?? ''
              : message.type === 'interactive'
                ? (message.interactive?.button_reply?.title ?? message.interactive?.list_reply?.title ?? '').trim()
                : message.type === 'button'
                  ? (message.button?.text ?? '').trim()
                  : ''; // audio, image… : pas encore pris en charge
          traiterWhatsApp(numero, texte).catch((err) => console.error('Erreur agent (WhatsApp Meta) :', err));
        }
      }
    }
  });

  return r;
}
