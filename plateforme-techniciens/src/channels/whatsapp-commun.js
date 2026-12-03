// Traitement commun des messages WhatsApp (Twilio ou Meta).
import { repondre, oublierConversation } from '../agent/agent.js';
import { envoyer } from '../services/notifications.js';

const filesWhatsApp = new Map(); // numéro -> promesse : un message à la fois par client

export function traiterWhatsApp(numero, texte) {
  const precedent = filesWhatsApp.get(numero) || Promise.resolve();
  const suivant = precedent.then(async () => {
    if (!texte) {
      await envoyer(numero, 'Je ne lis que les messages texte pour le moment. Décrivez-moi votre besoin en quelques mots.', { type: 'reponse' });
      return;
    }
    if (/^(recommencer|reset|nouveau)$/i.test(texte)) oublierConversation(`whatsapp:${numero}`);
    try {
      const reponse = await repondre({ conversationId: `whatsapp:${numero}`, canal: 'whatsapp', telephone: numero, message: texte });
      await envoyer(numero, reponse, { type: 'reponse' });
    } catch (err) {
      console.error('Erreur agent (WhatsApp) :', err);
      await envoyer(numero, 'Désolé, un problème technique est survenu. Réessayez dans quelques minutes.', { type: 'reponse' });
    }
  });
  filesWhatsApp.set(numero, suivant);
  suivant.finally(() => {
    if (filesWhatsApp.get(numero) === suivant) filesWhatsApp.delete(numero);
  }).catch(() => {});
  return suivant;
}
