// Configuration centrale. Toutes les valeurs se règlent dans le fichier .env
// (voir .env.example). Le métier et la ville sont paramétrables : la plateforme
// sert un seul métier à la fois.

const env = process.env;

function list(value, fallback) {
  if (!value) return fallback;
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export const config = {
  port: Number(env.PORT || 3000),
  publicUrl: (env.PUBLIC_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/$/, ''),
  dbPath: env.DB_PATH || './data/plateforme.db',

  // Les métiers techniques proposés aux clients.
  metiers: list(env.METIERS, [
    'Électricité',
    'Plomberie',
    'Froid et climatisation',
    'Électroménager',
    'Informatique et réseaux',
    'Téléphones et électronique',
    'Énergie solaire',
    'Groupe électrogène',
    'Vidéosurveillance et alarme',
    'Antenne et TV satellite',
    'Serrurerie',
    'Mécanique auto',
  ]),
  nomService: env.NOM_SERVICE || 'TechniCall',
  ville: env.VILLE || 'Abidjan',
  zones: list(env.ZONES, [
    'Cocody',
    'Plateau',
    'Yopougon',
    'Marcory',
    'Treichville',
    'Abobo',
    'Adjamé',
    'Koumassi',
    'Port-Bouët',
    'Bingerville',
  ]),
  fuseauHoraire: env.FUSEAU_HORAIRE || 'Africa/Abidjan',
  dureeInterventionMinutes: Number(env.DUREE_INTERVENTION_MIN || 120),
  // Délai laissé au technicien pour accepter une mission avant de la proposer au suivant.
  delaiAcceptationMinutes: Number(env.DELAI_ACCEPTATION_MIN || 30),

  // Agent IA (Claude)
  modele: env.CLAUDE_MODEL || 'claude-opus-5-5',
  effort: env.CLAUDE_EFFORT || 'low', // conversation courte au téléphone : on privilégie la rapidité

  // Twilio (téléphone + WhatsApp). Facultatif en développement.
  twilio: {
    accountSid: env.TWILIO_ACCOUNT_SID || '',
    authToken: env.TWILIO_AUTH_TOKEN || '',
    numeroWhatsApp: env.TWILIO_WHATSAPP_NUMBER || '', // ex. whatsapp:+14155238886
    numeroSms: env.TWILIO_SMS_NUMBER || '',
    verifierSignature: env.TWILIO_VERIFY_SIGNATURE !== 'false',
  },

  adminToken: env.ADMIN_TOKEN || '',
};

export const twilioActif = Boolean(config.twilio.accountSid && config.twilio.authToken);
