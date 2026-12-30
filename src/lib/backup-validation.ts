/**
 * Backup Validation Utilities
 * Verifies that backup and restore data match
 */

import { PrismaClient } from '@prisma/client'

type AnyPrismaClient = PrismaClient & any

export interface ValidationResult {
  tableName: string
  backupCount: number
  databaseCount: number
  match: boolean
  difference: number
  status: 'exact-match' | 'expected-difference' | 'unexpected-mismatch'
  notes?: string
}

export interface ValidationSummary {
  totalTables: number
  exactMatches: number
  expectedDifferences: number
  unexpectedMismatches: number
  results: ValidationResult[]
  overallStatus: 'success' | 'warning' | 'error'
}

/**
 * Count records in backup data
 */
export function countBackupRecords(backupData: any): Record<string, number> {
  const counts: Record<string, number> = {}

  // Handle v3.0 format (businessData/deviceData)
  if (backupData.businessData || backupData.deviceData) {
    // Count businessData
    if (backupData.businessData) {
      for (const [tableName, records] of Object.entries(backupData.businessData)) {
        if (Array.isArray(records)) {
          counts[tableName] = records.length
        }
      }
    }
    // Count deviceData
    if (backupData.deviceData) {
      for (const [tableName, records] of Object.entries(backupData.deviceData)) {
        if (Array.isArray(records)) {
          counts[tableName] = (counts[tableName] || 0) + records.length
        }
      }
    }
  } else {
    // v2.0 flat format
    for (const [key, value] of Object.entries(backupData)) {
      if (key !== 'metadata' && Array.isArray(value)) {
        counts[key] = value.length
      }
    }
  }

  return counts
}

/**
 * Count records in database after restore.
 * When backedUpBusinessIds is provided, attempts to scope counts by businessId
 * so that records from other businesses don't create false mismatches.
 */
export async function countDatabaseRecords(
  prisma: AnyPrismaClient,
  tableNames: string[],
  backedUpBusinessIds?: string[]
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {}

  for (const tableName of tableNames) {
    try {
      const modelName = findPrismaModelName(prisma, tableName)
      const model = prisma[modelName]

      if (model && typeof model.count === 'function') {
        let count: number | null = null

        // If we have backed-up business IDs, try a scoped count (business-specific OR null businessId)
        // This mirrors what the backup captures: records belonging to those businesses + shared records (null businessId)
        if (backedUpBusinessIds && backedUpBusinessIds.length > 0 && !SKIP_BUSINESS_SCOPING.has(tableName)) {
          try {
            count = await model.count({
              where: { OR: [{ businessId: { in: backedUpBusinessIds } }, { businessId: null }] }
            })
          } catch {
            // businessId may be non-nullable — retry without the null check
            try {
              count = await model.count({
                where: { businessId: { in: backedUpBusinessIds } }
              })
            } catch {
              // Table doesn't have a businessId field — fall through to global count
              count = null
            }
          }
        }

        // Fall back to global count if scoped count wasn't possible
        if (count === null) {
          count = await model.count()
        }

        counts[tableName] = count
      } else {
        console.warn(`[validation] Model ${modelName} not found or doesn't support count`)
        counts[tableName] = -1
      }
    } catch (error) {
      console.error(`[validation] Error counting ${tableName}:`, error)
      counts[tableName] = -1
    }
  }

  return counts
}

/**
 * Model name mappings (backup table names to Prisma model names)
 * Must be kept in sync with restore-clean.ts TABLE_TO_MODEL_MAPPING
 */
const TABLE_TO_MODEL_MAPPING: Record<string, string> = {
  'customerLaybys': 'customerLayby',
  'customerLaybyPayments': 'customerLaybyPayment',
  'customerDisplayAds': 'customerDisplayAd',
  // EOD / Cash Box
  'eodPaymentBatches': 'eODPaymentBatch',
  'cashBucketEntries': 'cashBucketEntry',
  'groupedEODRuns': 'groupedEODRun',
  'groupedEODRunDates': 'groupedEODRunDate',
  'cashAllocationReports': 'cashAllocationReport',
  'cashAllocationLineItems': 'cashAllocationLineItem',
  // Petty Cash / Per Diem
  'pettyCashTransactions': 'pettyCashTransaction',
  'paymentReversalLogs': 'paymentReversalLog',
  'ecocashConversions': 'ecocashConversion',
  // Business Loans
  'businessLoans': 'businessLoan',
  'businessLoanManagers': 'businessLoanManager',
  'businessLoanExpenses': 'businessLoanExpense',
  'businessLoanPreLockRepayments': 'businessLoanPreLockRepayment',
  'loanWithdrawalRequests': 'loanWithdrawalRequest',
  // Expense Account Auto Deposits / Rent Config
  'expenseAccountAutoDeposits': 'expenseAccountAutoDeposit',
  'businessRentConfigs': 'businessRentConfig',
  // POS Terminal Config
  'posTerminalConfigs': 'posTerminalConfig',
  // Notifications
  'appNotifications': 'appNotification',
  // Chicken Run
  'chickenBatches': 'chickenBatch',
  'chickenFeedLogs': 'chickenFeedLog',
  'chickenMedicationLogs': 'chickenMedicationLog',
  'chickenWeightLogs': 'chickenWeightLog',
  'chickenVaccinationSchedules': 'chickenVaccinationSchedule',
  'chickenVaccinationLogs': 'chickenVaccinationLog',
  'chickenBirdWeights': 'chickenBirdWeight',
  'chickenInventoryMovements': 'chickenInventoryMovement',
  'chickenUtilityCosts': 'chickenUtilityCost',
  'chickenLaborLogs': 'chickenLaborLog',
  // Stock Take Workflow
  'stockTakeDraftItems': 'stockTakeDraftItems',
  'stockTakeReportEmployees': 'stockTakeReportEmployees',
  // Custom Bulk Products
  'customBulkProducts': 'customBulkProducts',
  // Restaurant Prep Inventory Tracking (MBM-183)
  'menuItemInventoryConfigs': 'menuItemInventoryConfig',
  'menuItemInventoryBatches': 'menuItemInventoryBatch',
  // Salesperson EOD Reports (MBM-187)
  'salespersonEodReports': 'salespersonEodReport',
  // Asset Management (MBM-185)
  'assetCategories': 'assetCategory',
  'businessAssets': 'businessAsset',
  'assetDepreciationEntries': 'assetDepreciationEntry',
  'assetMaintenanceLogs': 'assetMaintenanceLog',
  'assetImages': 'assetImage',
  // Expiry Tracking (MBM-186)
  'itemExpiryBatches': 'itemExpiryBatch',
  'expiryActions': 'expiryAction',
  // Policy Management (MBM-189)
  'policyTemplates': 'policyTemplate',
  'policies': 'policy',
  'policyVersions': 'policyVersion',
  'policyAssignments': 'policyAssignment',
  'policyAcknowledgments': 'policyAcknowledgment',
  // Payment Cancellation & Manager Override (MBM-192)
  'managerOverrideLogs': 'managerOverrideLog',
  'orderCancellations': 'orderCancellation',
  // Smart Customer Display configs (MBM-232) — model name is singular (DisplayProductConfig)
  'displayProductConfigs': 'displayProductConfig',
  // Business Target & Cash-Flow Planning (MBM-288) — model names are singular
  'businessTargetConfigs': 'businessTargetConfig',
  'businessTargetCommitments': 'businessTargetCommitment',
  'businessTargetDayAdjustments': 'businessTargetDayAdjustment',
  'businessTradingSchedules': 'businessTradingSchedule',
}

/**
 * Tables where the backup intentionally captures only a subset of DB records.
 * Differences for these tables are expected and should not be flagged as errors.
 * - images: only employee profile photos are backed up (not clock-in photos, product images, etc.)
 */
const KNOWN_PARTIAL_BACKUP_TABLES = new Set(['images', 'clothingLabelPrintHistory', 'chatAttachments'])

/**
 * Tables that have a businessId field but should NOT be scoped by backedUpBusinessIds
 * during validation — because the backup captures ALL records for these tables globally
 * (e.g. records with orphaned/non-FK businessIds like demo businesses).
 */
const SKIP_BUSINESS_SCOPING = new Set([
  'externalClockIn',
  // Global reference/lookup tables — no businessId column
  'systemSettings',
  'emojiLookup',
  'jobTitles',
  'compensationTypes',
  'benefitTypes',
  'idFormatTemplates',
  'driverLicenseTemplates',
  'projectTypes',
  'payeTaxBrackets',
  'payrollTaxConstants',
  'inventoryDomains',
  'expenseDomains',
  'expenseCategories',
  'expenseSubcategories',
  'expenseSubSubcategories',
  // Supplier / contractor / payee category reference tables — no businessId column
  'supplierCategoryGroups',
  'supplierCategories',
  'contractorCategoryGroups',
  'contractorCategories',
  'payeeCategoryGroups',
  'payeeCategories',
  // Warehouse staging tables — no businessId column (MBM-222/224/225)
  'warehouseBatches',
  'warehouseItems',
  'warehouseReferenceLocks',
  'warehouseOrderRefs',
  // Scale/livestock child tables — no direct businessId (MBM-226)
  'livestockPurchaseLines',   // linked via sessionId, no businessId field
  // User/permission tables — no businessId column
  'users',
  'accounts',
  'permissions',
  'userPermissions',
  'permissionTemplates',
  'seedDataTemplates',
  'paymentNotes',
  'businessMemberships',
  // Images — has a businessId column since MBM-294, but backup still collects
  // by explicit reference (product/warehouse/category/receipt image ids), not
  // by scanning businessId, so a strict per-business count would false-fail.
  'images',
  // MBM-294: category reference image gallery — scoped by businessType via
  // an unconditional findMany() (shared reference data, no businessId column,
  // same pattern as inventoryDomains above).
  'categoryReferenceImages',
  // MBM-294: image<->tag join — no direct businessId column (scoped via its
  // tag's businessId instead).
  'imageTags',
  // MBM-295: Tags.businessId is nullable — a null row is a shared system
  // tag (e.g. the ~317 seeded clothing tags), backed up unconditionally
  // alongside each business's own custom tags (same OR pattern
  // businessCategories/categoryReferenceImages already use), so a strict
  // per-business count would false-fail exactly like those tables.
  'tags',
  // MBM-295: product<->tag join — no direct businessId column (scoped via
  // its product's businessId instead).
  'productTags',
  // Attribute Options: businessId is nullable — a null row is a shared
  // preset (e.g. the seeded clothing sizes/colors), backed up unconditionally
  // alongside each business's own custom values, same OR pattern as Tags.
  'attributeOptions',
  // Persons — global table
  'persons',
  // Expense account tables — backed up with findMany() (no business filter)
  'expenseAccounts',
  'expenseAccountGrants',
  'expenseAccountLoans',
  'expenseAccountDeposits',
  'expenseAccountPayments',
  'expenseAccountLenders',
  'businessTransferLedger',
  'internalLoans', 'internalLoanRepayments', // MBM-403: backed up unfiltered like the other expense tables
  'personalDepositSources',
  'expensePaymentReceipts',
  // Child tables linked via parent ID, not businessId
  'invoiceItems',
  'businessOrderItems',
  'customerLaybyPayments',
  'customerItemRequestDemands', 'customerItemRequestHistory', // MBM-405: scoped through customerItemRequests
  'employeeContracts',
  'contractBenefits',
  'contractRenewals',
  'employeeBenefits',
  'employeeAllowances',
  'employeeBonuses',
  'employeeDeductions',
  'employeeLoans',
  'employeeSalaryIncreases',
  'employeeLoanPayments',
  'employeeDeductionPayments',
  'productVariants',
  'productBarcodes',
  'productImages',
  'productAttributes',
  'businessLoanManagers',
  'businessLoanExpenses',
  'businessLoanPreLockRepayments',
  'cashAllocationLineItems',
  'groupedEODRunDates',
  'stockTakeDraftItems',
  'stockTakeReportEmployees',
  // Delivery (MBM-184) — child tables without businessId
  'deliveryAccountTransactions', // linked via accountId
  'deliveryOrderMeta',           // linked via orderId (no businessId field)
  'deliveryStatusHistory',       // linked via orderId (no businessId field)
  // Asset Management (MBM-185) — child tables without businessId; assetCategories has nullable businessId
  'assetCategories',             // businessId is nullable (system-wide defaults have null)
  'assetDepreciationEntries',    // linked via assetId
  'assetMaintenanceLogs',        // linked via assetId
  'assetImages',                 // linked via assetId
  // Policy Management (MBM-189) — child tables without businessId
  'policyTemplates',             // global reference table, no businessId
  'policyVersions',              // linked via policyId
  'policyAcknowledgments',       // linked via policyAssignmentId
  // Payment Cancellation & Manager Override (MBM-192) — user-scoped, no businessId field
  'managerOverrideCodes',        // userId FK, no businessId
  'managerOverrideCodeHistory',  // userId FK, no businessId
  // Combo Payment Requests & User Access (MBM-197) — keyed by accountId, not businessId
  'expenseAccountUserAccess',    // accountId + userId, no businessId
  'comboPaymentRequests',        // accountId FK, no businessId
  'comboPaymentRequestSections', // requestId child, no businessId
  'comboPaymentRequestItems',    // requestId child, no businessId
  'comboPaymentRequestReturns',  // MBM-333: requestId child, no businessId
  'restaurantExpenseLines',      // MBM-319: transactionId child, no businessId
  // Vehicle renewal workflow tables — scoped by vehicleId, not businessId
  'vehicleRenewalReceipts',      // vehicleId FK, no businessId column
  'vehicleExemptions',           // vehicleId FK, no businessId column
  'vehicleStatusHistory',        // MBM-305: vehicleId FK, no businessId column
  // Global lookup tables — no businessId
  'issuingAuthorities',          // standalone reference table
  'vehicleRetirementReasons',    // MBM-305: standalone reference table
  // Vehicle sub-tables — no direct businessId (linked via vehicleId)
  'vehicleDrivers',              // global driver table, no businessId
  'vehicleLicenses',             // vehicleId FK, no businessId
  'driverAuthorizations',        // composite driverId+vehicleId FK, no businessId
  'vehicleMaintenanceRecords',   // vehicleId FK, no businessId
  'vehicleMaintenanceServices',  // maintenanceRecordId child, no businessId
  'vehicleMaintenanceServiceExpenses', // serviceId child, no businessId
  // Project sub-tables — no direct businessId (linked via projectId)
  'projectStages',               // projectId FK, no businessId
  'projectContractors',          // projectId FK, no businessId
  'stageContractorAssignments',  // projectContractorId FK, no businessId
  'projectTransactions',         // projectId FK, no businessId
  'constructionExpenses',        // projectId FK, no businessId
  'constructionProjects',        // no businessId column
  // Leave policies — uses umbrellaBusinessId, backed up globally
  'leavePolicies',               // umbrellaBusinessId + optional businessId, backed up unscoped
  // Employee leave — linked via employeeId, not businessId
  'employeeLeaveRequests',       // employeeId FK, no direct businessId
  'employeeLeaveBalance',        // employeeId FK, no direct businessId
  'employeeAbsences',            // backed up globally, not scoped by business
  // Chat (MBM-210, extended MBM-301 for DM/group rooms)
  'chatRooms',                   // no businessId column — General + cross-business DMs/groups
  'chatMessages',                // roomId FK, no businessId column
  'chatParticipants',            // roomId + userId FK, no businessId column
  'chatMessageRecipients',       // messageId + userId FK, no businessId column
  'chatMessageDismissals',       // messageId + userId FK, no businessId column
  'chatMessageReactions',        // MBM-328: messageId + userId FK, no businessId column
  'sampleOfferPromoItems',       // MBM-329: offerId FK, no businessId column
  'sampleOfferSubstitutions',    // MBM-329: offerId FK, no businessId column
  'farmControlUserLinks',        // MBM-331: userId FK, no businessId column
  'farmCameraUserPreferences',   // MBM-331: userId FK, no businessId column
  'userPageVisits',              // MBM-360: userId FK, no businessId column
  'farmCameraAlertPauses',       // MBM-340 (added MBM-383): userId FK, no businessId column
  'chatAttachments',             // messageId (nullable) + uploadedBy FK, no businessId column
  // AYLI Combo child tables — no businessId (linked via comboId)
  'asYouLikeItComboSizes',       // comboId FK, no businessId field
  'asYouLikeItComboItems',       // comboId + poolItemId FKs, no businessId field
  // Smart display global settings — unique on businessId (one row per business, not a child table)
  'displayGlobalSettings',       // @unique businessId, backed up globally
  // Daily Special child table — no businessId (linked via dailySpecialId)
  'dailySpecialAddOn',           // dailySpecialId FK, no businessId field
  // Vehicle Service business type (MBM-262) — child tables without businessId
  'vehicleServiceContractorSkills',      // contractorId FK, no businessId
  'vehicleServiceContractorServices',    // contractorId FK, no businessId
  'vehicleServiceTasks',                 // jobId FK, no businessId
  'vehicleServiceContractorPayoutItems', // payoutId FK, no businessId
  'vehicleServicePartsRequests',         // jobId FK, no businessId
  'vehicleServiceJobParts',              // jobId FK, no businessId
  'vehiclePartCompatibility',            // productId FK, no businessId
  // Advance receipt review workflow (MBM-262) — expensePaymentId FK, no businessId
  'expensePaymentReceiptReviews',
  // R710 remote agents (MBM-272) — global, no businessId
  'r710RemoteAgents',
  'r710AgentRequestLog',
  // Workstation agent request log (MBM-275/283) — workstationAgentId FK, no businessId
  'workstationAgentRequestLog',
  // Payroll account transactions — DO have a direct businessId column, but
  // backup-clean.ts deliberately scopes them via the owning payroll account's
  // business instead (payroll_accounts.businessId, OR a shared/global
  // account with no owning business) — same OR-null pattern as
  // categoryReferenceImages/tags above. A naive direct-column scoped count
  // here would false-fail whenever a deposit/payment's own businessId
  // differs from its account's, which is a valid, expected case for shared
  // accounts, not a real mismatch.
  'payrollAccountDeposits',
  'payrollAccountPayments',
])

/**
 * Find Prisma model name from table name
 */
function findPrismaModelName(prisma: AnyPrismaClient, name: string): string {
  // Check explicit mappings first
  if (TABLE_TO_MODEL_MAPPING[name]) {
    return TABLE_TO_MODEL_MAPPING[name]
  }

  // Direct match
  if ((prisma as any)[name]) return name

  // Convert snake_case to camelCase
  const camel = name.replace(/_([a-z])/g, (_, ch) => ch.toUpperCase())
  if ((prisma as any)[camel]) return camel

  // Try lowercase comparison
  const lower = name.toLowerCase().replace(/_/g, '')
  for (const key of Object.keys(prisma)) {
    if (key.toLowerCase().replace(/_/g, '') === lower) {
      return key
    }
  }

  return name
}

/**
 * Validate backup vs database
 */
export async function validateBackupRestore(
  prisma: AnyPrismaClient,
  backupData: any,
  restoreResult?: {
    processed: number
    skippedRecords: number
    modelCounts: Record<string, { attempted: number; successful: number; skipped: number }>
  }
): Promise<ValidationSummary> {
  console.log('[validation] Starting backup validation...')

  // Count records in backup
  const backupCounts = countBackupRecords(backupData)
  const tableNames = Object.keys(backupCounts)

  console.log(`[validation] Found ${tableNames.length} tables in backup`)

  // Count records in database (scoped to backed-up businesses when available)
  const backedUpBusinessIds: string[] | undefined = backupData.metadata?.backedUpBusinessIds
  const dbCounts = await countDatabaseRecords(prisma, tableNames, backedUpBusinessIds)

  // Compare and build results
  const results: ValidationResult[] = []
  let exactMatches = 0
  let expectedDifferences = 0
  let unexpectedMismatches = 0

  for (const tableName of tableNames) {
    const backupCount = backupCounts[tableName] || 0
    const databaseCount = dbCounts[tableName] || 0
    const difference = Math.abs(backupCount - databaseCount)
    const match = backupCount === databaseCount

    // Get restore stats for this table
    const restoreStats = restoreResult?.modelCounts?.[tableName]
    const skipped = restoreStats?.skipped || 0

    let status: ValidationResult['status']
    let notes: string | undefined

    if (match) {
      status = 'exact-match'
      exactMatches++
    } else if (databaseCount === -1) {
      status = 'unexpected-mismatch'
      notes = 'Unable to count records in database'
      unexpectedMismatches++
    } else if (KNOWN_PARTIAL_BACKUP_TABLES.has(tableName)) {
      // Backup intentionally captures only a subset for this table
      status = 'expected-difference'
      notes = `Partial backup by design — backup contains ${backupCount} of ${databaseCount} records`
      expectedDifferences++
    } else if (databaseCount > backupCount) {
      // DB has more records than backup — data was added after the backup was taken.
      // This is always expected and not a cause for concern.
      status = 'expected-difference'
      notes = `Database has ${databaseCount - backupCount} record(s) added since backup was taken`
      expectedDifferences++
    } else if (restoreStats && backupCount === restoreStats.attempted && databaseCount === restoreStats.successful) {
      // Expected: some records were skipped due to foreign key constraints
      status = 'expected-difference'
      notes = `${skipped} records skipped during restore (foreign key constraints or validation errors)`
      expectedDifferences++
    } else if (difference <= skipped) {
      // Difference is within expected skipped range
      status = 'expected-difference'
      notes = `Difference matches skipped count (${skipped} skipped)`
      expectedDifferences++
    } else {
      // backupCount > databaseCount — backup has more data than the DB, which means data was lost
      status = 'unexpected-mismatch'
      notes = `Unexpected difference: backup=${backupCount}, database=${databaseCount}, skipped=${skipped}`
      unexpectedMismatches++
    }

    results.push({
      tableName,
      backupCount,
      databaseCount,
      match,
      difference,
      status,
      notes
    })

    console.log(`[validation] ${tableName}: backup=${backupCount}, db=${databaseCount}, status=${status}`)
  }

  // Sort results: mismatches first, then expected differences, then exact matches
  results.sort((a, b) => {
    const priority = { 'unexpected-mismatch': 0, 'expected-difference': 1, 'exact-match': 2 }
    return priority[a.status] - priority[b.status]
  })

  const overallStatus: ValidationSummary['overallStatus'] =
    unexpectedMismatches > 0 ? 'error' :
    expectedDifferences > 0 ? 'warning' :
    'success'

  const summary: ValidationSummary = {
    totalTables: tableNames.length,
    exactMatches,
    expectedDifferences,
    unexpectedMismatches,
    results,
    overallStatus
  }

  console.log('[validation] Validation complete:', {
    totalTables: summary.totalTables,
    exactMatches: summary.exactMatches,
    expectedDifferences: summary.expectedDifferences,
    unexpectedMismatches: summary.unexpectedMismatches,
    overallStatus: summary.overallStatus
  })

  return summary
}

/**
 * Format validation summary as human-readable text
 */
export function formatValidationSummary(summary: ValidationSummary): string {
  let text = `Backup Validation Report\n`
  text += `========================\n\n`

  // Overall status
  const statusEmoji = {
    'success': '✅',
    'warning': '⚠️',
    'error': '❌'
  }[summary.overallStatus]

  text += `Overall Status: ${statusEmoji} ${summary.overallStatus.toUpperCase()}\n\n`

  // Summary stats
  text += `Total Tables: ${summary.totalTables}\n`
  text += `✅ Exact Matches: ${summary.exactMatches}\n`
  text += `⚠️  Expected Differences: ${summary.expectedDifferences}\n`
  text += `❌ Unexpected Mismatches: ${summary.unexpectedMismatches}\n\n`

  // Detailed results
  if (summary.unexpectedMismatches > 0) {
    text += `\n❌ UNEXPECTED MISMATCHES:\n`
    text += `========================\n`
    summary.results
      .filter(r => r.status === 'unexpected-mismatch')
      .forEach(r => {
        text += `\n${r.tableName}:\n`
        text += `  Backup: ${r.backupCount} records\n`
        text += `  Database: ${r.databaseCount} records\n`
        text += `  Difference: ${r.difference}\n`
        if (r.notes) text += `  Notes: ${r.notes}\n`
      })
  }

  if (summary.expectedDifferences > 0) {
    text += `\n⚠️  EXPECTED DIFFERENCES:\n`
    text += `========================\n`
    summary.results
      .filter(r => r.status === 'expected-difference')
      .forEach(r => {
        text += `\n${r.tableName}:\n`
        text += `  Backup: ${r.backupCount} records\n`
        text += `  Database: ${r.databaseCount} records\n`
        text += `  Difference: ${r.difference}\n`
        if (r.notes) text += `  Notes: ${r.notes}\n`
      })
  }

  // Top exact matches (just count, not full list)
  if (summary.exactMatches > 0) {
    text += `\n✅ EXACT MATCHES: ${summary.exactMatches} tables\n`
    const topMatches = summary.results
      .filter(r => r.status === 'exact-match')
      .sort((a, b) => b.backupCount - a.backupCount)
      .slice(0, 10)

    if (topMatches.length > 0) {
      text += `Top ${topMatches.length} by record count:\n`
      topMatches.forEach(r => {
        text += `  • ${r.tableName}: ${r.backupCount} records\n`
      })
    }
  }

  return text
}
