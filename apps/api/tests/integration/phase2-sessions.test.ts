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
  iat?: number;
  exp?: number;
}

function decodePayload(token: string): TokenPayload {
  return JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as TokenPayload;
}

describeIfDb('T2-33 auth_session：会话登记、撤销与每请求校验', () => {
  let raw: ReturnType<typeof createPrismaClient>;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let operatorId = '';
  const sessionIds: string[] = [];

  async function login(): Promise<{ token: string; sid: string; csrf: string; refresh: string }> {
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
    const refresh = (res.cookies ?? []).find((cookie) => cookie.name === 'lab_refresh')?.value ?? '';
    expect(refresh).toBeTruthy();
    sessionIds.push(sid);
    return { token, sid, csrf, refresh };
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
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(900); // access 短 TTL 15m
    const session = await raw.authSession.findUniqueOrThrow({ where: { id: sid } });
    expect(session).toMatchObject({ userId: operatorId, familyId: sid, tokenVersion: 0, revokedAt: null });
    expect(session.refreshTokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(session.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(await me(token)).toBe(200);
    const loginAudit = await raw.auditLog.findFirst({
      where: { actorId: operatorId, action: 'auth.login', outcome: 'SUCCESS' },
      orderBy: { createdAt: 'desc' },
    });
    expect(loginAudit).toBeTruthy();
    const failedLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'operator', password: 'wrong-password' },
    });
    expect(failedLogin.statusCode).toBe(401);
    const failedAudit = await raw.auditLog.findFirst({
      where: { actorId: operatorId, action: 'auth.login.failed', outcome: 'FAILURE' },
      orderBy: { createdAt: 'desc' },
    });
    expect(failedAudit).toBeTruthy();
    const forbidden = await app.inject({
      method: 'PATCH',
      url: '/api/v1/devices/00000000-0000-4000-8000-000000000000',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'xx' },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(
      await raw.auditLog.findFirst({
        where: { actorId: operatorId, action: 'authz.forbidden' },
        orderBy: { createdAt: 'desc' },
      }),
    ).toBeTruthy();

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
    const logoutAudit = await raw.auditLog.findFirst({
      where: { actorId: operatorId, action: 'auth.logout', outcome: 'SUCCESS' },
    });
    expect(logoutAudit).toBeTruthy();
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

  it('refresh 轮换：旧 refresh 标记 ROTATED、签发新 access/refresh；旧 access 401；重用旧 refresh 撤销整个 family', async () => {
    const first = await login();
    const cookie = `lab_session=${first.token}; lab_refresh=${first.refresh}; lab_csrf=${first.csrf}`;
    const refreshRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { cookie, 'x-csrf-token': first.csrf },
    });
    expect(refreshRes.statusCode, refreshRes.body).toBe(200);
    const newToken = (refreshRes.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '';
    const newRefresh = (refreshRes.cookies ?? []).find((cookie) => cookie.name === 'lab_refresh')?.value ?? '';
    const newCsrf = (refreshRes.cookies ?? []).find((cookie) => cookie.name === 'lab_csrf')?.value ?? '';
    expect(newToken).toBeTruthy();
    expect(newRefresh).toBeTruthy();
    expect(newRefresh).not.toBe(first.refresh);
    const newSid = decodePayload(newToken).sid;
    sessionIds.push(newSid);

    expect(await me(newToken)).toBe(200);
    expect(await me(first.token)).toBe(401); // 旧 access 对应的会话已 ROTATED
    const oldRow = await raw.authSession.findUniqueOrThrow({ where: { id: first.sid } });
    expect(oldRow.revokeReason).toBe('ROTATED');
    const newRow = await raw.authSession.findUniqueOrThrow({ where: { id: newSid } });
    expect(newRow.familyId).toBe(oldRow.familyId);
    expect(newRow.rotatedFromId).toBe(first.sid);
    expect(newRow.tokenVersion).toBe(oldRow.tokenVersion + 1);
    expect(newRow.revokedAt).toBeNull();

    // 重用已轮换的旧 refresh → 撤销 family 中全部会话（新 access 立即失效）
    const reuse = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: {
        cookie: `lab_session=${newToken}; lab_refresh=${first.refresh}; lab_csrf=${newCsrf}`,
        'x-csrf-token': newCsrf,
      },
    });
    expect(reuse.statusCode).toBe(401);
    expect((await raw.authSession.findUniqueOrThrow({ where: { id: newSid } })).revokedAt).not.toBeNull();
    expect((await raw.authSession.findUniqueOrThrow({ where: { id: newSid } })).revokeReason).toBe('REFRESH_REUSE');
    expect(await me(newToken)).toBe(401);
  });

  it('空闲超时滑动窗口：idleExpiresAt 过期 → 401；剩余不足半窗时请求成功并滑动续期', async () => {
    const first = await login();
    const initial = await raw.authSession.findUniqueOrThrow({ where: { id: first.sid } });
    expect(initial.idleExpiresAt).not.toBeNull();
    await raw.authSession.update({
      where: { id: first.sid },
      data: { idleExpiresAt: new Date(Date.now() - 1_000) },
    });
    expect(await me(first.token)).toBe(401);

    const second = await login();
    const soon = new Date(Date.now() + 1_000);
    await raw.authSession.update({ where: { id: second.sid }, data: { idleExpiresAt: soon } });
    expect(await me(second.token)).toBe(200);
    const renewed = await raw.authSession.findUniqueOrThrow({ where: { id: second.sid } });
    expect(renewed.idleExpiresAt!.getTime()).toBeGreaterThan(soon.getTime());
    expect(renewed.lastUsedAt).not.toBeNull();
  });

  it('会话管理 API：列出活动会话并标记 current；撤销其他会话后该 token 401；撤销当前清 Cookie', async () => {
    const first = await login();
    const second = await login();
    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/sessions',
      headers: { authorization: `Bearer ${first.token}` },
    });
    expect(list.statusCode, list.body).toBe(200);
    const sessions = list.json().data as Array<{ id: string; current: boolean }>;
    expect(sessions.find((row) => row.id === first.sid)?.current).toBe(true);
    expect(sessions.find((row) => row.id === second.sid)?.current).toBe(false);

    const revokeSecond = await app.inject({
      method: 'DELETE',
      url: `/api/v1/auth/sessions/${second.sid}`,
      headers: { authorization: `Bearer ${first.token}` },
    });
    expect(revokeSecond.statusCode, revokeSecond.body).toBe(200);
    expect(revokeSecond.json().data).toMatchObject({ revoked: true, current: false });
    expect(await me(second.token)).toBe(401);
    expect(await me(first.token)).toBe(200);
    expect(
      (await raw.authSession.findUniqueOrThrow({ where: { id: second.sid } })).revokeReason,
    ).toBe('USER_REVOKED');

    const revokeCurrent = await app.inject({
      method: 'DELETE',
      url: `/api/v1/auth/sessions/${first.sid}`,
      headers: { authorization: `Bearer ${first.token}` },
    });
    expect(revokeCurrent.statusCode, revokeCurrent.body).toBe(200);
    expect(revokeCurrent.json().data).toMatchObject({ revoked: true, current: true });
    expect(String(revokeCurrent.headers['set-cookie'])).toMatch(/lab_session=;/);
    expect(await me(first.token)).toBe(401);
  });
});
