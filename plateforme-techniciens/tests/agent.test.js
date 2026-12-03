// Vérifie la boucle de l'agent avec un faux client Claude (aucun appel réseau).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resetDbForTests, getDb } from '../src/db.js';
import { inscrire } from '../src/services/techniciens.js';
import { repondre, definirClientPourTests } from '../src/agent/agent.js';

function fauxClient(reponses) {
  const requetes = [];
  return {
    requetes,
    beta: {
      messages: {
        create: async (params) => {
          requetes.push(structuredClone(params));
          return reponses.shift();
        },
      },
    },
  };
}

beforeEach(() => {
  resetDbForTests();
  inscrire({
    nom: 'Awa',
    telephone: '+237600000001',
    metiers: ['Froid et climatisation'],
    zones: ['Akwa'],
    consentement: true,
    disponibilites: [0, 1, 2, 3, 4, 5, 6].map((j) => ({ jour_semaine: j, debut: '00:00', fin: '23:59' })),
  });
});

test("l'agent appelle l'outil de réservation avec le numéro réel de l'appelant", async () => {
  const demain = new Date(Date.now() + 2 * 24 * 3600_000).toISOString().slice(0, 10);
  const client = fauxClient([
    {
      stop_reason: 'tool_use',
      content: [
        {
          type: 'tool_use',
          id: 't1',
          name: 'reserver_intervention',
          input: {
            client_nom: 'Koffi',
            client_telephone: '+237699999999', // l'agent se trompe de numéro…
            metier: 'Froid et climatisation',
            zone: 'Akwa',
            adresse: '',
            description: 'Climatiseur en panne',
            debut: `${demain}T10:00`,
            urgence: false,
          },
        },
      ],
    },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'C\'est réservé !' }] },
  ]);
  definirClientPourTests(client);

  const texte = await repondre({ conversationId: 'appel:CA1', canal: 'telephone', telephone: '+237600000000', message: 'Oui je confirme' });
  assert.equal(texte, "C'est réservé !");

  // …mais c'est le numéro de l'appelant qui est enregistré.
  const i = getDb().prepare('SELECT * FROM interventions').get();
  assert.equal(i.client_telephone, '+237600000000');
  assert.equal(i.canal, 'telephone');

  // Le résultat de l'outil a bien été renvoyé au modèle.
  const second = client.requetes[1].messages.at(-1).content[0];
  assert.equal(second.type, 'tool_result');
  assert.equal(second.tool_use_id, 't1');
  assert.equal(second.is_error, false);
  assert.match(client.requetes[0].system[1].text, /appel téléphonique/);
});

test("l'historique est conservé entre deux messages de la même conversation", async () => {
  const client = fauxClient([
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Dans quel quartier ?' }] },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Pour quand ?' }] },
  ]);
  definirClientPourTests(client);
  await repondre({ conversationId: 'whatsapp:+237600000000', canal: 'whatsapp', telephone: '+237600000000', message: 'Ma clim fuit' });
  await repondre({ conversationId: 'whatsapp:+237600000000', canal: 'whatsapp', telephone: '+237600000000', message: 'Akwa' });
  assert.equal(client.requetes[1].messages.length, 3);
});

test('un refus du modèle renvoie un message poli sans casser la conversation', async () => {
  definirClientPourTests(fauxClient([{ stop_reason: 'refusal', content: [] }]));
  const texte = await repondre({ conversationId: 'app:x', canal: 'app', message: '…' });
  assert.match(texte, /Désolé/);
  const ligne = getDb().prepare('SELECT messages FROM conversations WHERE id = ?').get('app:x');
  assert.deepEqual(JSON.parse(ligne.messages), []);
});

test('WhatsApp Meta : la signature du webhook est vérifiée', async () => {
  const { signatureValide } = await import('../src/channels/meta-whatsapp.js');
  const { createHmac } = await import('node:crypto');
  const corps = Buffer.from('{"entry":[]}');
  const bonne = 'sha256=' + createHmac('sha256', 'secret').update(corps).digest('hex');
  assert.equal(signatureValide(corps, bonne, 'secret'), true);
  assert.equal(signatureValide(corps, bonne, 'autre'), false);
  assert.equal(signatureValide(corps, undefined, 'secret'), false);
  assert.equal(signatureValide(corps, bonne, ''), false);
});
