-- MBM-396: back-entry days (sales written on paper during an outage, entered later under their date)
CREATE TABLE "back_entry_days" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "cashierId" TEXT NOT NULL,
    "businessDate" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cashAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "ecocashAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "notes" TEXT,
    "submittedAt" TIMESTAMP(3),
    "submittedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvedById" TEXT,
    "managerNotes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "back_entry_days_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "back_entry_days_businessId_cashierId_businessDate_key" ON "back_entry_days"("businessId", "cashierId", "businessDate");
CREATE INDEX "back_entry_days_businessId_status_idx" ON "back_entry_days"("businessId", "status");
CREATE INDEX "back_entry_days_cashierId_status_idx" ON "back_entry_days"("cashierId", "status");

ALTER TABLE "back_entry_days" ADD CONSTRAINT "back_entry_days_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "back_entry_days" ADD CONSTRAINT "back_entry_days_cashierId_fkey" FOREIGN KEY ("cashierId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "back_entry_days" ADD CONSTRAINT "back_entry_days_submittedById_fkey" FOREIGN KEY ("submittedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "back_entry_days" ADD CONSTRAINT "back_entry_days_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
