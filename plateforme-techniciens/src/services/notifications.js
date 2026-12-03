// Envoi des messages aux techniciens et aux clients.
// Ordre de priorité : WhatsApp via Meta (numéro camerounais) → WhatsApp ou SMS via
// Twilio → console (mode développement, aucun compte configuré).
import twilio from 'twilio';
import { config, metaActif, twilioActif } from '../config.js';

let clientTwilio;
function getTwilio() {
  if (!clientTwilio) clientTwilio = twilio(config.twilio.accountSid, config.twilio.authToken);
  return clientTwilio;
}

/** Messages envoyés, gardés en mémoire pour les tests et le mode développement. */
export const journal = [];

/** Envoi via l'API WhatsApp de Meta. */
async function envoyerMeta(numero, texte, type) {
  const { token, phoneNumberId, versionGraph, modeleNotification, langueModele } = config.meta;
  // Meta n'autorise un message libre que dans les 24 h qui suivent le dernier message de la
  // personne. Les notifications (nouvelle mission, confirmation…) passent donc par un modèle approuvé.
  const corps =
    type === 'notification' && modeleNotification
      ? {
          type: 'template',
          template: {
            name: modeleNotification,
            language: { code: langueModele },
            components: [
              {
                type: 'body',
                // Une variable de modèle ne peut contenir ni retour à la ligne ni longue suite d'espaces.
                parameters: [{ type: 'text', text: texte.replace(/\s*\n\s*/g, ' · ').replace(/ {2,}/g, ' ').slice(0, 1000) }],
              },
            ],
          },
        }
      : { type: 'text', text: { body: texte.slice(0, 4096), preview_url: false } };

  const r = await fetch(`https://graph.facebook.com/${versionGraph}/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: numero.replace(/^\+/, ''), ...corps }),
  });
  if (!r.ok) {
    const detail = await r.text();
    throw new Error(`Meta WhatsApp ${r.status} : ${detail.slice(0, 300)}`);
  }
}

/**
 * @param {string} telephone numéro au format international
 * @param {string} texte
 * @param {{ type?: 'notification' | 'reponse', whatsapp?: boolean }} [options]
 *   type « reponse » : réponse de l'agent dans une conversation en cours (message libre permis).
 */
export async function envoyer(telephone, texte, { type = 'notification', whatsapp = true } = {}) {
  const numero = telephone.replace(/^whatsapp:/, '');
  journal.push({ a: numero, texte, type, le: new Date().toISOString() });

  if (!metaActif && !twilioActif) {
    console.log(`[notification → ${numero}] ${texte}`);
    return { envoye: false, mode: 'console' };
  }
  try {
    if (whatsapp && metaActif) {
      await envoyerMeta(numero, texte, type);
      return { envoye: true, mode: 'whatsapp-meta' };
    }
    if (twilioActif && whatsapp && config.twilio.numeroWhatsApp) {
      await getTwilio().messages.create({ from: config.twilio.numeroWhatsApp, to: `whatsapp:${numero}`, body: texte });
      return { envoye: true, mode: 'whatsapp-twilio' };
    }
    if (twilioActif && config.twilio.numeroSms) {
      await getTwilio().messages.create({ from: config.twilio.numeroSms, to: numero, body: texte });
      return { envoye: true, mode: 'sms' };
    }
    console.warn("Aucun canal d'envoi configuré (Meta WhatsApp, ou numéro Twilio WhatsApp / SMS).");
    return { envoye: false, mode: 'aucun' };
  } catch (err) {
    // Une notification qui échoue ne doit pas faire échouer la réservation.
    console.error(`Échec d'envoi à ${numero} :`, err.message);
    return { envoye: false, mode: 'erreur', erreur: err.message };
  }
}
