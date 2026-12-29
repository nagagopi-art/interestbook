import { fileURLToPath } from 'node:url';

const env = process.env;
export const DATABASE_URL = env.DATABASE_URL || '';
export const DB_FILE = env.DB_FILE || fileURLToPath(new URL('../data/interest.db', import.meta.url));
export const DATABASE = { url: DATABASE_URL, file: DB_FILE };
export const PORT = Number(env.PORT) || 4000;
export const HOST = env.HOST || '0.0.0.0';
export const TIME_ZONE = env.TIME_ZONE || 'Asia/Kolkata';
// Shown on the public privacy page.
export const OPERATOR_NAME = (env.OPERATOR_NAME || '').trim();
export const CONTACT_EMAIL = (env.CONTACT_EMAIL || '').trim();
export const SETUP_CODE = (env.SETUP_CODE || '').trim();
