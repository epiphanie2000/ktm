// Les dates sont manipulées en heure locale de la ville servie, au format
// "YYYY-MM-DDTHH:MM". Les calculs se font sur une horloge "naïve" (sans
// changement d'heure), ce qui convient aux pays sans heure d'été.
import { config } from '../config.js';

const JOURS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const MOIS = [
  'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
];

const FORMAT_LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export function estDateLocale(str) {
  return typeof str === 'string' && FORMAT_LOCAL.test(str);
}

export function versMs(str) {
  const m = FORMAT_LOCAL.exec(str);
  if (!m) throw new Error(`Date invalide « ${str} » (format attendu AAAA-MM-JJTHH:MM)`);
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
}

export function depuisMs(ms) {
  return new Date(ms).toISOString().slice(0, 16);
}

export function ajouterMinutes(str, minutes) {
  return depuisMs(versMs(str) + minutes * 60_000);
}

export function jourSemaine(str) {
  return new Date(versMs(str)).getUTCDay();
}

export function maintenantLocal(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: config.fuseauHoraire,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** "HH:MM" -> minutes depuis minuit */
export function minutesDuJour(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function estHeure(hhmm) {
  return typeof hhmm === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm);
}

/** "2026-12-07T14:00" -> "lundi 7 décembre à 14h00" */
export function libelle(str) {
  const d = new Date(versMs(str));
  const h = String(d.getUTCHours()).padStart(2, '0');
  const min = String(d.getUTCMinutes()).padStart(2, '0');
  return `${JOURS[d.getUTCDay()]} ${d.getUTCDate()} ${MOIS[d.getUTCMonth()]} à ${h}h${min}`;
}

export function chevauche(debutA, finA, debutB, finB) {
  return debutA < finB && debutB < finA;
}

export { JOURS };
