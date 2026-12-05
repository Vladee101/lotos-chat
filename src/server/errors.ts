export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const errors = {
  validation: (message = 'Проверьте введённые данные') => new AppError(422, 'VALIDATION_ERROR', message),
  auth: () => new AppError(401, 'AUTH_REQUIRED', 'Требуется вход в систему'),
  access: () => new AppError(403, 'ACCESS_DENIED', 'Недостаточно прав для выполнения действия'),
  notFound: (code = 'NOT_FOUND', message = 'Объект не найден') => new AppError(404, code, message),
  conflict: (message = 'Конфликт текущего состояния') => new AppError(409, 'CONFLICT', message),
  bplusUnavailable: () => new AppError(503, 'BPLUS_UNAVAILABLE', 'Сервис договоров временно недоступен. Повторите позже'),
};
