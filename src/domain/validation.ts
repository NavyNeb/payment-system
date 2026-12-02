import { ValidationError } from './errors.js';

export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const REFERENCE_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export function parseUserId(value: unknown): string {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    throw new ValidationError('userId invalide (1 à 64 caractères : lettres, chiffres, _ ou -)');
  }
  return value;
}

export function parseReference(value: unknown): string {
  if (typeof value !== 'string' || !REFERENCE_PATTERN.test(value)) {
    throw new ValidationError(
      'reference invalide (1 à 128 caractères : lettres, chiffres, . _ : ou -)',
    );
  }
  return value;
}

export function parseOptionalText(value: unknown, field: string, max = 255): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > max) {
    throw new ValidationError(`${field} doit être une chaîne de ${max} caractères maximum`);
  }
  return value;
}
