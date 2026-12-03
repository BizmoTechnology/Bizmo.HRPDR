-- CreateEnum
CREATE TYPE "TrainingTrackStatus" AS ENUM ('NOT_NEEDED', 'PLANNED', 'IN_PROGRESS', 'COMPLETED');

-- CreateTable
CREATE TABLE "PersonnelTraining" (
    "id" TEXT NOT NULL,
    "personnelId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "TrainingTrackStatus" NOT NULL,
    "trainer" TEXT,
    "plannedAt" DATE,
    "completedAt" DATE,
    "note" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PersonnelTraining_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PersonnelTraining_organizationId_idx" ON "PersonnelTraining"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "PersonnelTraining_personnelId_name_key" ON "PersonnelTraining"("personnelId", "name");

-- AddForeignKey
ALTER TABLE "PersonnelTraining" ADD CONSTRAINT "PersonnelTraining_personnelId_fkey" FOREIGN KEY ("personnelId") REFERENCES "Personnel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

