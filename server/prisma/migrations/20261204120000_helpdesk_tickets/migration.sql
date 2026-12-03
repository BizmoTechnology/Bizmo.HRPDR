-- CreateEnum
CREATE TYPE "HelpdeskRequesterKind" AS ENUM ('USER', 'PERSONNEL');

-- CreateTable
CREATE TABLE "HelpdeskTicket" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "requesterKind" "HelpdeskRequesterKind" NOT NULL,
    "requesterId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "urgency" TEXT,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'new',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HelpdeskTicket_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HelpdeskTicket_code_key" ON "HelpdeskTicket"("code");

-- CreateIndex
CREATE INDEX "HelpdeskTicket_organizationId_requesterKind_requesterId_cre_idx" ON "HelpdeskTicket"("organizationId", "requesterKind", "requesterId", "createdAt");
