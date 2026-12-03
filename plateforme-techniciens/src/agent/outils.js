// Outils que l'agent IA peut appeler. Chaque outil vérifie lui-même ses
// paramètres : l'agent ne réserve jamais rien sans passer par ces fonctions.
import { config } from '../config.js';
import * as planning from '../services/planning.js';
import { ErreurValidation } from '../services/techniciens.js';

const objet = (properties, required) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

export const definitionsOutils = [
  {
    name: 'rechercher_creneaux',
    description:
      'Cherche les créneaux où au moins un technicien est libre dans une zone, sur la période demandée par le client. ' +
      'À appeler dès que la zone et la période sont connues, avant de proposer une heure au client.',
    input_schema: objet(
      {
        metier: { type: 'string', enum: config.metiers, description: 'Le métier qui correspond au problème du client' },
        zone: { type: 'string', description: `Quartier du client, parmi : ${config.zones.join(', ')}` },
        du: { type: 'string', description: 'Début de la période, heure locale, format AAAA-MM-JJTHH:MM' },
        au: { type: 'string', description: 'Fin de la période, heure locale, format AAAA-MM-JJTHH:MM' },
      },
      ['metier', 'zone', 'du', 'au'],
    ),
    strict: true,
  },
  {
    name: 'reserver_intervention',
    description:
      'Réserve une intervention sur un créneau renvoyé par rechercher_creneaux et la propose au technicien le plus adapté. ' +
      'N\'appeler qu\'après accord explicite du client sur le créneau et récapitulatif des informations.',
    input_schema: objet(
      {
        client_nom: { type: 'string' },
        client_telephone: { type: 'string', description: 'Numéro au format international, ex. +2250700000000' },
        metier: { type: 'string', enum: config.metiers },
        zone: { type: 'string' },
        adresse: { type: 'string', description: 'Repère ou adresse précise ; chaîne vide si inconnue' },
        description: { type: 'string', description: 'Le problème décrit par le client (appareil, panne, symptômes)' },
        debut: { type: 'string', description: 'Début du créneau choisi, AAAA-MM-JJTHH:MM' },
        urgence: { type: 'boolean' },
      },
      ['client_nom', 'client_telephone', 'metier', 'zone', 'adresse', 'description', 'debut', 'urgence'],
    ),
    strict: true,
  },
  {
    name: 'consulter_interventions',
    description: 'Liste les interventions d\'un client (statut, créneau, technicien attribué une fois confirmé).',
    input_schema: objet({ telephone: { type: 'string' } }, ['telephone']),
    strict: true,
  },
  {
    name: 'annuler_intervention',
    description: 'Annule une intervention du client. Demander confirmation au client avant.',
    input_schema: objet({ reference: { type: 'string' }, telephone: { type: 'string' } }, ['reference', 'telephone']),
    strict: true,
  },
  {
    name: 'noter_intervention',
    description: 'Enregistre la note (1 à 5) donnée par le client à une intervention terminée.',
    input_schema: objet(
      { reference: { type: 'string' }, telephone: { type: 'string' }, note: { type: 'integer' } },
      ['reference', 'telephone', 'note'],
    ),
    strict: true,
  },
];

/**
 * Exécute un outil. `contexte.telephone` est le numéro réel de l'appelant
 * (téléphone / WhatsApp) : il remplace celui que l'agent aurait pu saisir, pour
 * qu'un appelant ne puisse ni consulter ni annuler les rendez-vous d'un autre.
 */
export async function executerOutil(nom, entree, contexte) {
  const tel = contexte.telephone || entree.telephone || entree.client_telephone;
  try {
    switch (nom) {
      case 'rechercher_creneaux':
        return planning.rechercherCreneaux(entree);
      case 'reserver_intervention':
        return await planning.reserver({
          ...entree,
          client_telephone: contexte.telephone || entree.client_telephone,
          canal: contexte.canal,
        });
      case 'consulter_interventions':
        return { interventions: planning.interventionsClient(tel) };
      case 'annuler_intervention':
        return await planning.annuler(entree.reference, tel);
      case 'noter_intervention':
        return planning.noter(entree.reference, tel, entree.note);
      default:
        return { erreur: `Outil inconnu : ${nom}` };
    }
  } catch (err) {
    if (err instanceof ErreurValidation) return { erreur: err.message };
    throw err;
  }
}
