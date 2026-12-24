// lib/api-auth.ts — API auth helper: supports both cookie (web) and Bearer token (Flutter)
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { users } from '@/lib/db/schema';
import { eq, isNull, and } from 'drizzle-orm';
import { SignJWT, jwtVerify } from 'jose';
import bcrypt from 'bcryptjs';
import { isInternalCustomerEmail, normalizeLoginIdentifier } from '@/lib/registration-utils';

const TOKEN_EXPIRY = '30d';

// Resolved per call: builds run without AUTH_SECRET, but signing or verifying a
// token must never fall back to a guessable key.
function jwtSecret(): Uint8Array {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error('AUTH_SECRET is not configured');
  return new TextEncoder().encode(secret);
}

export interface ApiUser {
  id: number;
  name: string;
  email: string | null;
  role: string;
  phone: string | null;
}

// Sign a JWT for Flutter/mobile clients
export async function signApiToken(user: ApiUser): Promise<string> {
  return new SignJWT({ id: user.id, email: user.email, role: user.role })
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime(TOKEN_EXPIRY)
    .setIssuedAt()
    .sign(jwtSecret());
}

// Verify Bearer token from Authorization header
async function verifyBearerToken(token: string): Promise<ApiUser | null> {
  try {
    const { payload } = await jwtVerify(token, jwtSecret());
    const userId = payload.id as number;

    const rows = await db.select()
      .from(users)
      .where(and(eq(users.id, userId), isNull(users.deletedAt)))
      .limit(1);
    if (rows.length === 0) return null;

    const user = rows[0];
    return {
      id: user.id,
      name: user.name,
      email: isInternalCustomerEmail(user.email) ? null : user.email,
      role: user.role ?? 'customer',
      phone: user.phone,
    };
  } catch {
    return null;
  }
}

// Get authenticated user from request — tries Bearer token first, then cookie session
export async function getApiUser(request: Request): Promise<ApiUser | null> {
  // 1. Try Bearer token (Flutter/mobile)
  const authHeader = request.headers.get('authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice(7);
    return verifyBearerToken(token);
  }

  // 2. Fall back to cookie session (web)
  const session = await auth();
  if (!session?.user?.id) return null;

  return {
    id: Number(session.user.id),
    name: session.user.name ?? '',
    email: session.user.email ?? null,
    role: (session.user as { role?: string }).role ?? 'customer',
    phone: null,
  };
}

// Login helper: verify credentials and return user + token
export async function loginWithCredentials(
  identifierInput: string,
  password: string,
): Promise<{ user: ApiUser; token: string } | null> {
  const identifier = normalizeLoginIdentifier(identifierInput);
  if (!identifier) return null;
  const rows = await db.select()
    .from(users)
    .where(and(
      identifier.type === 'email' ? eq(users.email, identifier.value) : eq(users.phone, identifier.value),
      isNull(users.deletedAt),
    ))
    .limit(1);
  if (rows.length === 0) return null;

  const user = rows[0];
  const isValid = await bcrypt.compare(password, user.password);
  if (!isValid) return null;

  const apiUser: ApiUser = {
    id: user.id,
    name: user.name,
    email: isInternalCustomerEmail(user.email) ? null : user.email,
    role: user.role ?? 'customer',
    phone: user.phone,
  };

  const token = await signApiToken(apiUser);
  return { user: apiUser, token };
}
