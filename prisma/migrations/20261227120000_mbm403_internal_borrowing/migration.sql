-- MBM-403: borrowing between a business's own accounts at approval (tracked internal loans),
-- shortfall recorded at request time, back-dated (paper) expense marker, per-account "can lend" switch.

-- AlterTable
ALTER TABLE "expense_accounts" ADD COLUMN     "canLend" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "expense_account_payments" ADD COLUMN     "isBackdated" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "shortAtRequest" DECIMAL(12,2);

-- AlterTable
ALTER TABLE "petty_cash_requests" ADD COLUMN     "shortAtRequest" DECIMAL(12,2);

-- CreateTable
CREATE TABLE "internal_loans" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "lenderAccountId" TEXT NOT NULL,
    "borrowerType" TEXT NOT NULL,
    "borrowerAccountId" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "remainingAmount" DECIMAL(12,2) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OUTSTANDING',
    "borrowedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requestType" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "requestedBy" TEXT,
    "approvedBy" TEXT NOT NULL,
    "lenderPaymentId" TEXT NOT NULL,
    "borrowerDepositId" TEXT,
    "cashBucketEntryId" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "internal_loans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "internal_loan_repayments" (
    "id" TEXT NOT NULL,
    "loanId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "repaidAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "method" TEXT NOT NULL,
    "repaidBy" TEXT NOT NULL,
    "lenderDepositId" TEXT NOT NULL,
    "borrowerPaymentId" TEXT,
    "cashBucketEntryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "internal_loan_repayments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "internal_loans_lenderPaymentId_key" ON "internal_loans"("lenderPaymentId");

-- CreateIndex
CREATE UNIQUE INDEX "internal_loans_borrowerDepositId_key" ON "internal_loans"("borrowerDepositId");

-- CreateIndex
CREATE UNIQUE INDEX "internal_loans_cashBucketEntryId_key" ON "internal_loans"("cashBucketEntryId");

-- CreateIndex
CREATE INDEX "internal_loans_businessId_status_idx" ON "internal_loans"("businessId", "status");

-- CreateIndex
CREATE INDEX "internal_loans_lenderAccountId_idx" ON "internal_loans"("lenderAccountId");

-- CreateIndex
CREATE INDEX "internal_loans_borrowerAccountId_idx" ON "internal_loans"("borrowerAccountId");

-- CreateIndex
CREATE INDEX "internal_loans_requestType_requestId_idx" ON "internal_loans"("requestType", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "internal_loan_repayments_lenderDepositId_key" ON "internal_loan_repayments"("lenderDepositId");

-- CreateIndex
CREATE UNIQUE INDEX "internal_loan_repayments_borrowerPaymentId_key" ON "internal_loan_repayments"("borrowerPaymentId");

-- CreateIndex
CREATE UNIQUE INDEX "internal_loan_repayments_cashBucketEntryId_key" ON "internal_loan_repayments"("cashBucketEntryId");

-- CreateIndex
CREATE INDEX "internal_loan_repayments_loanId_idx" ON "internal_loan_repayments"("loanId");

-- AddForeignKey
ALTER TABLE "internal_loans" ADD CONSTRAINT "internal_loans_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "internal_loans" ADD CONSTRAINT "internal_loans_lenderAccountId_fkey" FOREIGN KEY ("lenderAccountId") REFERENCES "expense_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "internal_loans" ADD CONSTRAINT "internal_loans_borrowerAccountId_fkey" FOREIGN KEY ("borrowerAccountId") REFERENCES "expense_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "internal_loan_repayments" ADD CONSTRAINT "internal_loan_repayments_loanId_fkey" FOREIGN KEY ("loanId") REFERENCES "internal_loans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

