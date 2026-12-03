# Plateforme techniciens + agent IA

Mise en relation « à la Yango » entre clients et techniciens de tous les métiers techniques
(électricité, plomberie, climatisation, électroménager, informatique, solaire, etc.), dans une ville du Cameroun (Douala par défaut, Yaoundé en un réglage).
Un client appelle, écrit sur WhatsApp ou ouvre l'application : l'agent IA lui demande son
problème (et en déduit le métier), son quartier et **la période où il est disponible**, consulte le calendrier des
techniciens, propose des créneaux libres et réserve. Le technicien choisi reçoit la mission
sur WhatsApp et l'accepte dans l'application ; s'il refuse ou ne répond pas sous 30 min,
elle passe automatiquement au technicien suivant.

## Ce qui est inclus

| Partie | Fichiers |
|---|---|
| Agent IA (Claude) : conversation + outils de réservation | `src/agent/` |
| Calendrier, attribution, relance, annulation, notes | `src/services/planning.js` |
| Inscription des techniciens, planning hebdo, absences | `src/services/techniciens.js` |
| Appel téléphonique (voix, reconnaissance vocale en français) | `src/channels/twilio.js` → `/twilio/voix` |
| WhatsApp (Meta, numéro +237) | `src/channels/meta-whatsapp.js` → `/meta/whatsapp` |
| WhatsApp (Twilio, en secours) | `src/channels/twilio.js` → `/twilio/whatsapp` |
| Application mobile installable (PWA) : chat client + espace technicien | `public/` |
| API JSON de l'application et de l'administration | `src/channels/api.js` |

La liste des métiers, la ville et les quartiers se règlent dans `.env` (par défaut :
12 métiers techniques, 20 quartiers de Douala ; une liste pour Yaoundé est fournie). Un technicien peut exercer plusieurs métiers.

## Démarrer en local

Node.js 22.13 ou plus récent.

```bash
cd plateforme-techniciens
npm install
cp .env.example .env      # puis remplir ANTHROPIC_API_KEY
npm run seed              # 3 techniciens de démonstration (affiche leurs codes d'accès)
npm start                 # http://localhost:3000
npm test                  # tests (sans appel réseau)
```

- `http://localhost:3000/` : l'application client (discussion avec l'agent).
- `http://localhost:3000/technicien.html` : inscription et espace technicien.

Sans Twilio configuré, les messages destinés aux techniciens et aux clients s'affichent dans
la console.

## Brancher WhatsApp au Cameroun (Meta, recommandé)

WhatsApp est le canal principal au Cameroun, et l'API officielle de Meta accepte un numéro
camerounais (une puce MTN ou Orange dédiée, qui ne doit pas déjà être utilisée sur
l'application WhatsApp).

1. Créer un compte Meta Business et une application sur developers.facebook.com,
   ajouter le produit WhatsApp et y enregistrer le numéro +237.
2. Remplir `META_WHATSAPP_TOKEN` (jeton permanent d'un utilisateur système),
   `META_PHONE_NUMBER_ID`, `META_APP_SECRET` et choisir `META_VERIFY_TOKEN`.
3. Webhook : URL `https://votre-domaine.com/meta/whatsapp`, jeton = `META_VERIFY_TOKEN`,
   s'abonner au champ `messages`.
4. Faire approuver un modèle de message de type « Utilitaire » dont le corps est `{{1}}`
   (ou une phrase contenant `{{1}}`) et mettre son nom dans `META_MODELE_NOTIFICATION`.
   Il sert à prévenir les techniciens des nouvelles missions : Meta interdit les messages
   libres à quelqu'un qui n'a pas écrit dans les dernières 24 heures.

## Brancher le téléphone (Twilio)

Twilio ne semble pas proposer de numéro local +237. Options : un numéro Twilio étranger
(appel international pour le client), ou un renvoi d'appel depuis une ligne MTN / Orange vers
ce numéro, ou plus tard un opérateur camerounais de téléphonie (SIP) branché sur le même
fonctionnement.


1. Créer un compte Twilio, acheter un numéro avec la voix, et activer WhatsApp (bac à sable
   pour tester, puis numéro WhatsApp Business validé par Meta pour la production).
2. Remplir `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_NUMBER` et
   `PUBLIC_URL` (le serveur doit être joignable en https).
3. Dans la console Twilio, sur le numéro :
   - *A call comes in* → `POST https://votre-domaine.com/twilio/voix`
   - *Call status changes* → `POST https://votre-domaine.com/twilio/voix/fin`
   - WhatsApp, *When a message comes in* → `POST https://votre-domaine.com/twilio/whatsapp`

Les requêtes Twilio sont vérifiées par signature. Pendant que l'agent réfléchit, l'appelant
entend une courte pause : la réponse est calculée en arrière-plan pour ne jamais dépasser
le délai de 15 s de Twilio.

## Comment l'agent travaille

L'agent (modèle `claude-opus-5-5`, effort `low` pour répondre vite au téléphone) dispose
de cinq outils : `rechercher_creneaux`, `reserver_intervention`, `consulter_interventions`,
`annuler_intervention`, `noter_intervention`. Il ne peut rien inventer : créneaux,
références et techniciens viennent uniquement de la base.

Protections :
- au téléphone et sur WhatsApp, le numéro utilisé est celui de l'appelant, pas celui que
  l'agent saisit : personne ne peut consulter ou annuler les rendez-vous d'un autre ;
- le numéro du client n'est montré au technicien qu'après acceptation, et celui du
  technicien au client qu'après confirmation ;
- en cas de refus du modèle pour raison de sécurité, l'API bascule sur un modèle de repli
  (`fallbacks: "default"`).

## Données personnelles des techniciens

Les techniciens s'inscrivent eux-mêmes et cochent un consentement explicite avant que leur
contact soit transmis aux clients. Pour recruter ceux qui sont déjà listés sur des sites
commerciaux, envoyez-leur le lien `/technicien.html` plutôt que d'importer leurs contacts
sans accord (lois sur les données personnelles, conditions d'utilisation des sites).

## Mise en production : à prévoir

- Hébergement https (VPS, Render, Railway…) et sauvegarde du fichier SQLite, ou passage à
  PostgreSQL si le volume grandit.
- Un tableau de bord d'administration (les routes `/api/admin/*` existent déjà).
- Validation des techniciens (pièce d'identité, diplôme) avant activation.
- Paiement mobile (MTN Mobile Money, Orange Money) si la plateforme prend une commission.
