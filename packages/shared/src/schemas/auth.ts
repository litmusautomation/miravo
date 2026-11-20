import { z } from "zod";

export const LoginRequestSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

export const LoginResponseSchema = z.object({
  ok: z.literal(true),
  changePassword: z.boolean(),
});

export const ChangePasswordRequestSchema = z.object({
  oldPassword: z.string().min(1),
  newPassword: z.string().min(6),
});

export const ChangePasswordResponseSchema = z.object({
  ok: z.literal(true),
});

export const AuthStatusResponseSchema = z.object({
  authenticated: z.boolean(),
  username: z.string().optional(),
});

export const PersistedCredentialSchema = z.object({
  password: z.string().min(1),
});
