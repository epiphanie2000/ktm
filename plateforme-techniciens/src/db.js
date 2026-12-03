import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from './config.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS techniciens (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  nom           TEXT NOT NULL,
  telephone     TEXT NOT NULL UNIQUE,
  whatsapp      TEXT,
  metiers       TEXT NOT NULL,            -- JSON : ["Électricité","Plomberie"]
  zones         TEXT NOT NULL,            -- JSON : ["Cocody","Plateau"]
  competences   TEXT NOT NULL DEFAULT '', -- texte libre : "split, armoire, chambre froide"
  experience_ans INTEGER NOT NULL DEFAULT 0,
  tarif_deplacement INTEGER,              -- en monnaie locale, facultatif
  source        TEXT,                     -- où le technicien a trouvé la plateforme / site où il est référencé
  consentement  INTEGER NOT NULL,         -- 1 = a accepté que son contact soit transmis aux clients
  actif         INTEGER NOT NULL DEFAULT 1,
  note_moyenne  REAL,
  nb_avis       INTEGER NOT NULL DEFAULT 0,
  token_hash    TEXT NOT NULL,            -- hash du code d'accès à l'espace technicien
  cree_le       TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Disponibilités hebdomadaires récurrentes (0 = dimanche … 6 = samedi), heures locales "HH:MM".
CREATE TABLE IF NOT EXISTS disponibilites (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  technicien_id INTEGER NOT NULL REFERENCES techniciens(id) ON DELETE CASCADE,
  jour_semaine  INTEGER NOT NULL CHECK (jour_semaine BETWEEN 0 AND 6),
  debut         TEXT NOT NULL,
  fin           TEXT NOT NULL
);

-- Absences ponctuelles (congés, maladie…) : "YYYY-MM-DDTHH:MM" en heure locale.
CREATE TABLE IF NOT EXISTS indisponibilites (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  technicien_id INTEGER NOT NULL REFERENCES techniciens(id) ON DELETE CASCADE,
  debut         TEXT NOT NULL,
  fin           TEXT NOT NULL,
  motif         TEXT
);

CREATE TABLE IF NOT EXISTS interventions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  reference     TEXT NOT NULL UNIQUE,
  technicien_id INTEGER REFERENCES techniciens(id),
  client_nom    TEXT NOT NULL,
  client_telephone TEXT NOT NULL,
  metier        TEXT NOT NULL,
  zone          TEXT NOT NULL,
  adresse       TEXT,
  description   TEXT NOT NULL,
  urgence       INTEGER NOT NULL DEFAULT 0,
  debut         TEXT NOT NULL,            -- "YYYY-MM-DDTHH:MM" heure locale
  fin           TEXT NOT NULL,
  -- proposee : envoyée au technicien, en attente de sa réponse
  -- confirmee : acceptée par le technicien
  -- en_attente : aucun technicien libre, l'équipe doit rappeler
  -- terminee, annulee
  statut        TEXT NOT NULL,
  canal         TEXT NOT NULL,            -- telephone | whatsapp | app
  refus         TEXT NOT NULL DEFAULT '[]', -- JSON : ids des techniciens ayant refusé
  propose_le    TEXT,
  note_client   INTEGER,
  cree_le       TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Historique des échanges avec l'agent IA, par conversation (appel, numéro WhatsApp, session appli).
CREATE TABLE IF NOT EXISTS conversations (
  id            TEXT PRIMARY KEY,
  canal         TEXT NOT NULL,
  telephone     TEXT,
  messages      TEXT NOT NULL DEFAULT '[]',
  mis_a_jour_le TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_interventions_tech ON interventions(technicien_id, debut);
CREATE INDEX IF NOT EXISTS idx_dispo_tech ON disponibilites(technicien_id);
`;

let db;

export function getDb() {
  if (!db) {
    if (config.dbPath !== ':memory:') mkdirSync(dirname(config.dbPath), { recursive: true });
    db = new DatabaseSync(config.dbPath);
    db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
    db.exec(SCHEMA);
  }
  return db;
}

/** Pour les tests : repartir d'une base vide en mémoire. */
export function resetDbForTests() {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

export function transaction(fn) {
  const d = getDb();
  d.exec('BEGIN IMMEDIATE');
  try {
    const result = fn(d);
    d.exec('COMMIT');
    return result;
  } catch (err) {
    d.exec('ROLLBACK');
    throw err;
  }
}
