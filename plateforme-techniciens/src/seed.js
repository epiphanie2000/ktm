// Crée quelques techniciens fictifs pour tester la plateforme en local.
import { getDb } from './db.js';
import { inscrire } from './services/techniciens.js';

getDb();
const semaine = [1, 2, 3, 4, 5, 6].map((j) => ({ jour_semaine: j, debut: '08:00', fin: '18:00' }));
const exemples = [
  { nom: 'Technicien démo A', telephone: '+2250100000001', metiers: ['Froid et climatisation', 'Électroménager'], zones: ['Cocody', 'Plateau'], experience_ans: 8 },
  { nom: 'Technicien démo B', telephone: '+2250100000002', metiers: ['Électricité', 'Énergie solaire'], zones: ['Cocody', 'Marcory'], experience_ans: 3 },
  { nom: 'Technicien démo C', telephone: '+2250100000003', metiers: ['Plomberie'], zones: ['Yopougon', 'Cocody'], experience_ans: 5 },
];
for (const e of exemples) {
  try {
    const { technicien, token } = inscrire({ ...e, consentement: true, disponibilites: semaine });
    console.log(`${technicien.nom} — code d'accès : ${token}`);
  } catch (err) {
    console.log(`${e.nom} : ${err.message}`);
  }
}
