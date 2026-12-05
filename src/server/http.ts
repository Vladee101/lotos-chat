import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { AppError } from './errors.js';

export function asyncRoute<T extends Request = Request>(
  handler: (req: T, res: Response, next: NextFunction) => Promise<unknown>,
) {
  return (req: T, res: Response, next: NextFunction) => {
    void handler(req, res, next).catch(next);
  };
}

export function correlation(req: Request, res: Response, next: NextFunction): void {
  req.correlationId = randomUUID();
  res.setHeader('X-Correlation-Id', req.correlationId);
  next();
}

export function notFound(_req: Request, _res: Response, next: NextFunction): void {
  next(new AppError(404, 'NOT_FOUND', 'Метод не найден'));
}

export function errorHandler(error: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) return;
  if (error instanceof AppError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message } });
    return;
  }
  if (error instanceof SyntaxError && 'body' in error) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Некорректный JSON' } });
    return;
  }
  console.error(`[${req.correlationId}] request failed`, error);
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Не удалось выполнить действие. Повторите попытку',
    },
  });
}
