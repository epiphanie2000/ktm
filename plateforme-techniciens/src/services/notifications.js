// Envoi des messages aux techniciens et aux clients : WhatsApp en priorité,
// SMS sinon. Sans compte Twilio configuré, les messages sont seulement
// affichés dans la console (mode développement).
import twilio from 'twilio';
import { config, twilioActif } from '../config.js';

let client;
function getClient() {
  if (!client) client = twilio(config.twilio.accountSid, config.twilio.authToken);
  return client;
}

/** Messages envoyés, gardés en mémoire pour les tests et le mode développement. */
export const journal = [];

export async function envoyer(telephone, texte, { whatsapp = true } = {}) {
  const numero = telephone.replace(/^whatsapp:/, '');
  journal.push({ a: numero, texte, le: new Date().toISOString() });

  if (!twilioActif) {
    console.log(`[notification → ${numero}] ${texte}`);
    return { envoye: false, mode: 'console' };
  }
  try {
    if (whatsapp && config.twilio.numeroWhatsApp) {
      await getClient().messages.create({
        from: config.twilio.numeroWhatsApp,
        to: `whatsapp:${numero}`,
        body: texte,
      });
      return { envoye: true, mode: 'whatsapp' };
    }
    if (config.twilio.numeroSms) {
      await getClient().messages.create({ from: config.twilio.numeroSms, to: numero, body: texte });
      return { envoye: true, mode: 'sms' };
    }
    console.warn('Aucun numéro d\'envoi Twilio configuré (TWILIO_WHATSAPP_NUMBER ou TWILIO_SMS_NUMBER).');
    return { envoye: false, mode: 'aucun' };
  } catch (err) {
    // Une notification qui échoue ne doit pas faire échouer la réservation.
    console.error(`Échec d'envoi à ${numero} :`, err.message);
    return { envoye: false, mode: 'erreur', erreur: err.message };
  }
}
