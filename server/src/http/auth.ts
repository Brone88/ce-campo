/**
 * Auth contract shared by API routes (task 5) and agent/chat routes (task 4).
 * Task 5 implements `sessionMiddleware` (cookie session → req.user) in src/http/session.ts
 * and mounts it before every /api, /identity and /admin/api router.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";

export interface SessionUser {
  id: string;
  role: "player" | "gestore";
  /** Structures the gestore manages (empty for players). */
  structureIds: string[];
}

export interface AdminSession {
  email: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: SessionUser;
      admin?: AdminSession;
    }
  }
}

export const requireUser: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  if (!req.user) {
    res.status(401).json({ error: "unauthenticated" });
    return;
  }
  next();
};

export const requireRole =
  (role: SessionUser["role"]): RequestHandler =>
  (req, res, next) => {
    if (!req.user) {
      res.status(401).json({ error: "unauthenticated" });
      return;
    }
    if (req.user.role !== role) {
      res.status(403).json({ error: "forbidden" });
      return;
    }
    next();
  };

export const requireAdmin: RequestHandler = (req, res, next) => {
  if (!req.admin) {
    res.status(401).json({ error: "admin_unauthenticated" });
    return;
  }
  next();
};
