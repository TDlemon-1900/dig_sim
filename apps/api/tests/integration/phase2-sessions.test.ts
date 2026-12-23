/**
 * T2-33 起步：auth_session 登录落库 + 每请求会话校验 + 登出撤销 + tokenVersion 失效。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { createPrismaClient } from '../../src/db/prisma';

const dbReady = await (async () => {
  try {
    const prisma = createPrismaClient();
    await prisma.$queryRaw`SELECT 1`;
    const count = await prisma.user.count();
    await prisma.$disconnect();
    return count > 0;
  } catch {
    return false;
  }
})();
const describeIfDb = dbReady ? describe : describe.skip;

interface TokenPayload {
  sub: string;
  sid: string;
  tv: number;
}

function decodePayload(token: string): TokenPayload {
  return JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as TokenPayload;
}

describeIfDb('T2-33 auth_session：会话登记、撤销与每请求校验', () => {
  let raw: ReturnType<typeof createPrismaClient>;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let operatorId = '';
  const sessionIds: string[] = [];

  async function login(): Promise<{ token: string; sid: string; csrf: string }> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'operator', password: 'Operator@12345' },
    });
    expect(res.statusCode).toBe(200);
    const token = (res.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '';
    expect(token).toBeTruthy();
    const sid = decodePayload(token).sid;
    const csrf = (res.cookies ?? []).find((cookie) => cookie.name === 'lab_csrf')?.value ?? '';
    expect(csrf).toBeTruthy();
    sessionIds.push(sid);
    return { token, sid, csrf };
  }

  async function me(token: string): Promise<number> {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    return res.statusCode;
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    operatorId = (await raw.user.findUniqueOrThrow({ where: { username: 'operator' } })).id;
  });

  afterAll(async () => {
    if (raw) {
      if (sessionIds.length > 0) await raw.authSession.deleteMany({ where: { id: { in: sessionIds } } });
      await raw.$disconnect();
    }
    if (app) await app.close();
  });

  it('登录写 auth_session（familyId/expiresAt/tokenVersion）；tokenVersion 变更后旧 token 下一次请求 401', async () => {
    const { token, sid } = await login();
    const payload = decodePayload(token);
    expect(payload.tv).toBe(0);
    const session = await raw.authSession.findUniqueOrThrow({ where: { id: sid } });
    expect(session).toMatchObject({ userId: operatorId, familyId: sid, tokenVersion: 0, revokedAt: null });
    expect(session.refreshTokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(session.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(await me(token)).toBe(200);

    await raw.authSession.update({ where: { id: sid }, data: { tokenVersion: { increment: 1 } } });
    expect(await me(token)).toBe(401);
  });

  it('登出撤销 authSession → 旧 token 401；重复登出仍 200；会话过期后旧 token 401', async () => {
    const { token, sid } = await login();
    expect(await me(token)).toBe(200);
    const logout = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(logout.statusCode).toBe(200);
    const revoked = await raw.authSession.findUniqueOrThrow({ where: { id: sid } });
    expect(revoked.revokedAt).not.toBeNull();
    expect(revoked.revokeReason).toBe('LOGOUT');
    expect(await me(token)).toBe(401);
    const again = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(again.statusCode).toBe(200);

    const second = await login();
    expect(await me(second.token)).toBe(200);
    await raw.authSession.update({
      where: { id: second.sid },
      data: {
        issuedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    expect(await me(second.token)).toBe(401);
  });

  it('无 sid/tv 的旧式 JWT 被拒绝（不含会话上下文的 token 不得通行）', async () => {
    const legacy = app.jwt.sign({ sub: operatorId, username: 'operator', role: 'OPERATOR' });
    expect(await me(legacy)).toBe(401);
  });

  it('Cookie 写请求 CSRF 双提交：无/错 X-CSRF-Token → 403 且会话不撤销；匹配 → 登出成功', async () => {
    const { token, sid, csrf } = await login();
    const cookie = `lab_session=${token}; lab_csrf=${csrf}`;
    const missing = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie } });
    expect(missing.statusCode).toBe(403);
    expect(await me(token)).toBe(200);
    const wrong = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { cookie, 'x-csrf-token': 'wrong-token' },
    });
    expect(wrong.statusCode).toBe(403);
    expect(await me(token)).toBe(200);

    const okLogout = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { cookie, 'x-csrf-token': csrf },
    });
    expect(okLogout.statusCode).toBe(200);
    expect((await raw.authSession.findUniqueOrThrow({ where: { id: sid } })).revokedAt).not.toBeNull();
    expect(await me(token)).toBe(401);
  });
});
