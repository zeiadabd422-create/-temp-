export class AppError extends Error {
  constructor(
    message: string,
    public readonly code = 'APP_ERROR',
    public readonly userMessage = 'Something went wrong. Please try again.',
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class ValidationError extends AppError {
  constructor(
    message: string,
    userMessage = 'The provided information is invalid.'
  ) {
    super(message, 'VALIDATION_ERROR', userMessage);
  }
}

export class PermissionError extends AppError {
  constructor(
    message = 'Permission denied.',
    userMessage = 'You do not have permission to do that.'
  ) {
    super(message, 'PERMISSION_ERROR', userMessage);
  }
}
