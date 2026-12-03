import { prisma } from "../../lib/prisma.js";
import type { HelpdeskIdentity, RequesterKind } from "./helpdesk.service.js";

/** Taleplerim izi (HelpdeskTicket). Rotalar bu arayüzle çalışır; testler bellek içi bir sürüm verir. */
export interface HelpdeskTicketRow {
  code: string;
  type: string;
  urgency: string | null;
  title: string;
  status: string;
  createdAt: Date;
}

export interface HelpdeskStore {
  /** Aynı kod yeniden gelirse (idempotent tekrar) kayıt çoğalmaz */
  record(t: {
    organizationId: string;
    requesterKind: RequesterKind;
    requesterId: string;
    code: string;
    type: string;
    urgency: string | null;
    title: string;
    status: string;
  }): Promise<void>;
  listMine(q: { organizationId: string; requesterKind: RequesterKind; requesterId: string; limit: number }): Promise<HelpdeskTicketRow[]>;
  updateStatus(code: string, status: string): Promise<void>;
}

export type IdentityLoader = (kind: RequesterKind, id: string, organizationId: string) => Promise<HelpdeskIdentity | null>;

export const prismaHelpdeskStore: HelpdeskStore = {
  async record(t) {
    await prisma.helpdeskTicket.upsert({
      where: { code: t.code },
      create: t,
      update: { status: t.status },
    });
  },
  async listMine(q) {
    return prisma.helpdeskTicket.findMany({
      where: { organizationId: q.organizationId, requesterKind: q.requesterKind, requesterId: q.requesterId },
      orderBy: { createdAt: "desc" },
      take: q.limit,
      select: { code: true, type: true, urgency: true, title: true, status: true, createdAt: true },
    });
  },
  async updateStatus(code, status) {
    await prisma.helpdeskTicket.update({ where: { code }, data: { status } });
  },
};

/** Oturumdaki kişi: yönetici (User) ya da personel (Personnel); kurum dışı, silinmiş kayıt dönmez */
export const prismaIdentityLoader: IdentityLoader = async (kind, id, organizationId) => {
  if (kind === "USER") {
    const u = await prisma.user.findFirst({
      where: { id, organizationId, deletedAt: null },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        externalId: true,
        externalProvider: true,
        organization: { select: { slug: true } },
      },
    });
    if (!u) return null;
    return {
      kind,
      id: u.id,
      organizationId,
      organizationSlug: u.organization.slug,
      name: u.name,
      email: u.email,
      role: u.role,
      externalId: u.externalId,
      externalProvider: u.externalProvider,
    };
  }
  const p = await prisma.personnel.findFirst({
    where: { id, organizationId, deletedAt: null },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      externalId: true,
      externalProvider: true,
      organization: { select: { slug: true } },
    },
  });
  if (!p) return null;
  return {
    kind,
    id: p.id,
    organizationId,
    organizationSlug: p.organization.slug,
    name: `${p.firstName} ${p.lastName}`.trim(),
    email: p.email,
    externalId: p.externalId,
    externalProvider: p.externalProvider,
  };
};
