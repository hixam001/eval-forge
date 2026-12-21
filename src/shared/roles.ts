import { z } from 'zod';

export const USER_ROLES = ['admin', 'evaluator', 'viewer'] as const;

export const UserRoleSchema = z.enum(USER_ROLES);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const AuthContextSchema = z.object({
  userId: z.number().int().positive(),
  username: z.string().min(1).max(50),
  role: UserRoleSchema,
});
export type AuthContext = z.infer<typeof AuthContextSchema>;

export function canCreateWorkspace(role: UserRole): boolean {
  return role === 'admin' || role === 'evaluator';
}

export function canLaunchRun(role: UserRole): boolean {
  return role === 'admin' || role === 'evaluator';
}

export function canManageRoles(role: UserRole): boolean {
  return role === 'admin';
}
