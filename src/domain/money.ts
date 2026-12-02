import { ValidationError } from './errors.js';

/**
 * Les montants sont des ENTIERS exprimés dans l'unité minimale de la devise.
 * Le FCFA (XOF) n'a pas de subdivision : 1 unité = 1 FCFA. Aucun flottant n'est
 * jamais utilisé, ce qui exclut toute erreur d'arrondi (0.1 + 0.2 !== 0.3).
 */
export const CURRENCY = 'XOF';

/** Plafond volontairement très inférieur à Number.MAX_SAFE_INTEGER (~9e15). */
export const MAX_AMOUNT = 1_000_000_000_000;

function assertInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new ValidationError(`${field} doit être un nombre entier`);
  }
  return value;
}

/** Montant d'un paiement : entier strictement positif. */
export function parseAmount(value: unknown, field = 'amount'): number {
  const n = assertInteger(value, field);
  if (n <= 0) throw new ValidationError(`${field} doit être strictement positif`);
  if (n > MAX_AMOUNT) throw new ValidationError(`${field} dépasse le maximum autorisé (${MAX_AMOUNT})`);
  return n;
}

/** Solde initial : entier positif ou nul. */
export function parseBalance(value: unknown, field = 'balance'): number {
  const n = assertInteger(value, field);
  if (n < 0) throw new ValidationError(`${field} ne peut pas être négatif`);
  if (n > MAX_AMOUNT) throw new ValidationError(`${field} dépasse le maximum autorisé (${MAX_AMOUNT})`);
  return n;
}
