// L'agent IA : il converse avec le client (téléphone, WhatsApp ou appli),
// demande le problème, le quartier et la période souhaitée, consulte le
// calendrier des techniciens et réserve l'intervention.
import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';
import { getDb } from '../db.js';
import { libelle, maintenantLocal } from '../services/temps.js';
import { definitionsOutils, executerOutil } from './outils.js';

let client;
function getClient() {
  // Les identifiants sont lus dans l'environnement (ANTHROPIC_API_KEY).
  if (!client) client = new Anthropic();
  return client;
}

/** Permet aux tests de remplacer l'API par un faux client. */
export function definirClientPourTests(faux) {
  client = faux;
}

const MAX_TOURS_OUTILS = 8;

function consignesSysteme() {
  return `Tu es l'assistant de ${config.nomService}, une plateforme qui met en relation les habitants de ${config.ville} avec des techniciens indépendants.
Métiers proposés : ${config.metiers.join(', ')}.
Tu fonctionnes comme une application de course, mais pour un dépannage : le client dit ce dont il a besoin, quand et où, et la plateforme lui envoie un technicien vérifié.

Ce que tu fais, dans l'ordre :
1. Accueillir le client et comprendre son problème (appareil, panne, depuis quand, urgence). Déduis-en le métier concerné ; en cas de doute (ex. « plus de courant » : électricité ou groupe électrogène ?), pose une question. Si aucun métier ne correspond, dis-le simplement.
2. Demander son quartier. Zones desservies : ${config.zones.join(', ')}. Si le quartier n'est pas dans la liste, propose la zone la plus proche ou explique qu'elle n'est pas encore desservie.
3. Demander sur quelle période il est disponible (jour, matin / après-midi / heure). Transforme sa réponse en dates précises, puis appelle rechercher_creneaux.
4. Proposer au plus trois créneaux libres, en langage naturel (« demain à 10 h »). S'il n'y a rien, propose d'élargir la période.
5. Demander son nom, et un repère ou une adresse. Récapituler, obtenir son accord, puis appeler reserver_intervention.
6. Donner la référence et expliquer la suite : le technicien confirme, puis le client reçoit son nom et son numéro par message.

Tu peux aussi consulter, annuler ou noter une intervention existante.

Règles :
- Ne jamais inventer un créneau, un technicien, un prix ou une référence : seules les réponses des outils font foi.
- Ne jamais promettre un tarif : le technicien établit le devis sur place.
- Si le client décrit un danger (odeur de gaz, fils électriques fondus, fumée), dis-lui d'abord de couper le courant ou le gaz et d'appeler les secours si nécessaire.
- Le Cameroun est bilingue : réponds en français ou en anglais selon la langue du client (français par défaut). Comprends aussi le pidgin et le camfranglais, mais réponds dans un français ou un anglais simple.
- Les numéros camerounais s'écrivent +237 suivi de 9 chiffres (ex. +237 6XX XX XX XX).
- Une question à la fois. Reste bref, chaleureux et concret.
- Une intervention dure environ ${config.dureeInterventionMinutes} minutes.`;
}

function consignesCanal(canal, telephone) {
  const tel = telephone
    ? `Le numéro du client est ${telephone} : ne le lui redemande pas.`
    : 'Demande le numéro de téléphone du client avant de réserver.';
  const style = {
    telephone:
      'Canal : appel téléphonique. Ta réponse est lue à voix haute par une synthèse vocale : phrases courtes, pas de listes, pas de symboles, pas d\'émojis, deux ou trois phrases au maximum. Dis les heures en toutes lettres (« dix heures »).',
    whatsapp: 'Canal : WhatsApp. Messages courts, pas de mise en forme Markdown sauf *gras* avec parcimonie.',
    app: 'Canal : application mobile (chat). Messages courts ; les listes simples sont permises.',
  }[canal];
  return `${style}\n${tel}\nDate et heure actuelles à ${config.ville} : ${libelle(maintenantLocal())} (${maintenantLocal()}).`;
}

function chargerConversation(id, canal, telephone) {
  const db = getDb();
  const ligne = db.prepare('SELECT messages FROM conversations WHERE id = ?').get(id);
  if (ligne) return JSON.parse(ligne.messages);
  db.prepare('INSERT INTO conversations (id, canal, telephone) VALUES (?, ?, ?)').run(id, canal, telephone || null);
  return [];
}

function sauverConversation(id, messages) {
  getDb()
    .prepare(`UPDATE conversations SET messages = ?, mis_a_jour_le = datetime('now') WHERE id = ?`)
    .run(JSON.stringify(messages), id);
}

export function oublierConversation(id) {
  getDb().prepare('DELETE FROM conversations WHERE id = ?').run(id);
}

function texteDe(reponse) {
  return reponse.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

/**
 * Traite un message du client et renvoie la réponse de l'agent.
 * @param {object} p
 * @param {string} p.conversationId identifiant stable (CallSid, numéro WhatsApp, session appli)
 * @param {'telephone'|'whatsapp'|'app'} p.canal
 * @param {string} [p.telephone] numéro vérifié de l'appelant, s'il est connu
 * @param {string} p.message texte du client
 */
export async function repondre({ conversationId, canal, telephone, message }) {
  const messages = chargerConversation(conversationId, canal, telephone);
  messages.push({ role: 'user', content: message });

  const system = [
    // Bloc stable en premier (mis en cache), puis le bloc qui change à chaque appel.
    { type: 'text', text: consignesSysteme(), cache_control: { type: 'ephemeral' } },
    { type: 'text', text: consignesCanal(canal, telephone) },
  ];

  for (let tour = 0; tour < MAX_TOURS_OUTILS; tour++) {
    const reponse = await getClient().beta.messages.create({
      model: config.modele,
      max_tokens: 4000,
      output_config: { effort: config.effort },
      // En cas de refus pour raison de sécurité, l'API relance la requête sur un modèle de repli.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system,
      tools: definitionsOutils,
      messages,
    });

    if (reponse.stop_reason === 'refusal') {
      // On ne garde pas l'échange refusé dans l'historique.
      messages.pop();
      sauverConversation(conversationId, messages);
      return 'Désolé, je ne peux pas traiter cette demande. Je peux vous aider à réserver un technicien.';
    }

    messages.push({ role: 'assistant', content: reponse.content });

    if (reponse.stop_reason === 'pause_turn') continue;

    const appels = reponse.content.filter((b) => b.type === 'tool_use');
    if (reponse.stop_reason !== 'tool_use' || appels.length === 0) {
      sauverConversation(conversationId, messages);
      return texteDe(reponse) || 'Pouvez-vous répéter, s\'il vous plaît ?';
    }

    const resultats = [];
    for (const appel of appels) {
      let contenu;
      let erreur = false;
      try {
        contenu = await executerOutil(appel.name, appel.input, { canal, telephone });
        erreur = Boolean(contenu?.erreur);
      } catch (err) {
        console.error(`Erreur dans l'outil ${appel.name} :`, err);
        contenu = { erreur: 'Erreur interne, réessayez ou proposez au client d\'être rappelé.' };
        erreur = true;
      }
      resultats.push({
        type: 'tool_result',
        tool_use_id: appel.id,
        content: JSON.stringify(contenu),
        is_error: erreur,
      });
    }
    messages.push({ role: 'user', content: resultats });
  }

  sauverConversation(conversationId, messages);
  return 'Je rencontre une difficulté. Un conseiller va vous rappeler rapidement.';
}
