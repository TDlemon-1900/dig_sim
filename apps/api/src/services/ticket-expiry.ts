/**
 * Phase 2 / T2-31 + T2-33：工单到期清理。
 * 对 APPROVED/ACTIVE 且 expiresAt 已过的 access_ticket：
 *  - status → EXPIRED（保留 grants 记录用于历史审计；auth 计算已排除非 APPROVED/ACTIVE）；
 *  - 写 system audit `access_ticket.expire`；
 *  - 撤销该 requester 的全部活跃 auth_session（revokeReason=TICKET_EXPIRED），强制重新登录。
 * 幂等：重复调用不会再次处理已 EXPIRED 的工单。
 */
import type { PrismaClient } from '../../generated/prisma/client';

export interface TicketExpiryResult {
  expired: number;
  revokedSessions: number;
  expiredTicketIds: string[];
}

export async function expireAccessTickets(
  db: PrismaClient,
  options: { now?: Date; ticketIds?: string[] } = {},
): Promise<TicketExpiryResult> {
  const now = options.now ?? new Date();
  return db.$transaction(async (tx) => {
    const tickets = await tx.accessTicket.findMany({
      where: {
        status: { in: ['APPROVED', 'ACTIVE'] },
        expiresAt: { not: null, lt: now },
        ...(options.ticketIds ? { id: { in: options.ticketIds } } : {}),
      },
      select: { id: true, ticketNo: true, requesterId: true },
    });
    if (tickets.length === 0) return { expired: 0, revokedSessions: 0, expiredTicketIds: [] };
    for (const ticket of tickets) {
      await tx.accessTicket.update({ where: { id: ticket.id }, data: { status: 'EXPIRED' } });
      await tx.auditLog.create({
        data: {
          actorId: null,
          actorName: '系统自动',
          actorRole: '系统',
          action: 'access_ticket.expire',
          entityType: 'AccessTicket',
          entityId: ticket.id,
          summary: `工单 ${ticket.ticketNo} 已到期自动失效`,
          details: { requesterId: ticket.requesterId },
        },
      });
    }
    const requesterIds = [...new Set(tickets.map((ticket) => ticket.requesterId))];
    const sessions = await tx.authSession.updateMany({
      where: { userId: { in: requesterIds }, revokedAt: null },
      data: { revokedAt: now, revokeReason: 'TICKET_EXPIRED' },
    });
    return {
      expired: tickets.length,
      revokedSessions: sessions.count,
      expiredTicketIds: tickets.map((ticket) => ticket.id),
    };
  });
}
