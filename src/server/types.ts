export type UserRole = 'employee' | 'admin';

export interface AuthUser {
  id: string;
  login: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
}

export interface AuthSession {
  id: string;
  csrfToken: string;
  expiresAt: Date;
}

export interface Conversation {
  id: string;
  type: 'general' | 'contract' | 'closed';
  accessType: 'all_employees' | 'participants';
  title: string;
  createdBy: string | null;
  createdAt: string;
  archivedAt: string | null;
  lastActivityAt: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      session?: AuthSession;
      correlationId: string;
    }
  }
}

export {};
