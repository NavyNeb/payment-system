/** Erreur métier : porte un code stable et le statut HTTP associé. */
export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends AppError {
  constructor(message: string) {
    super('VALIDATION_ERROR', message, 400);
  }
}

export class UserNotFoundError extends AppError {
  constructor(userId: string) {
    super('USER_NOT_FOUND', `Utilisateur introuvable : ${userId}`, 404);
  }
}

export class PaymentNotFoundError extends AppError {
  constructor(reference: string) {
    super('PAYMENT_NOT_FOUND', `Paiement introuvable : ${reference}`, 404);
  }
}

export class UserAlreadyExistsError extends AppError {
  constructor(userId: string) {
    super('USER_ALREADY_EXISTS', `Un utilisateur existe déjà avec l'id : ${userId}`, 409);
  }
}

/** Même référence réutilisée avec un contenu différent (autre utilisateur ou autre montant). */
export class ReferenceConflictError extends AppError {
  constructor(reference: string) {
    super(
      'REFERENCE_CONFLICT',
      `La référence « ${reference} » est déjà utilisée par un paiement différent`,
      409,
    );
  }
}
