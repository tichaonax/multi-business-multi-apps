/**
 * Clean Backup Implementation v3.0
 * Creates deterministic, flat backups without nested relations
 * Suitable for cross-machine restore with predictable results
 *
 * Supports:
 * - Full backups (all businesses)
 * - Business-specific backups (with all dependencies)
 * - Full-device backups (includes device-specific sync state)
 * - Compression
 */

import { PrismaClient } from '@prisma/client'
import { makeBackupSeal } from '@/lib/backup-seal'
import crypto from 'crypto'
import os from 'os'
import fs from 'fs'
import { createGzip } from 'zlib'
import { RESTORE_ORDER } from './restore-clean'
import { listOrganizationFiles } from './org-files'

export interface BackupMetadata {
  // Version
  version: string // "3.0"

  /** Written only by writeCleanBackupStream. 2 = tables written in
   * RESTORE_ORDER (dependency order), safe to restore via a single
   * sequential streaming pass. Absent/1 = legacy in-memory format, order
   * not guaranteed - restore via the original restoreCleanBackup() path. */
  formatVersion?: number

  // Source device identification
  sourceNodeId: string
  sourceDeviceId?: string
  sourceDeviceName?: string
  sourceHostname?: string
  sourcePlatform?: string

  // MBM-384: the organization whose data this is (absent = made before
  // organizations existed, i.e. the default organization's data)
  // MBM-393: databaseName, the database it was taken from (shown on restore)
  organization?: { id: string; slug: string; name: string; databaseName?: string }

  // Backup creation metadata
  timestamp: string
  createdBy?: string

  // Backup type and scope
  backupType: 'full' | 'business-specific' | 'full-device'

  // Business filtering
  businessFilter?: {
    businessId?: string
    includeDemoData: boolean
  }

  // List of actual business IDs captured in this backup (used for scoped validation)
  backedUpBusinessIds?: string[]

  // Incremental backup (Phase 5, MBM-294 §3.5): when set, this backup only
  // includes Images blobs created after `since` — every other table is still
  // captured in full (images are the actual size driver; everything else is
  // cheap metadata, so there's no real size win from watermark-filtering it
  // too). Must be restored ON TOP OF the full backup identified by
  // `baseBackupTimestamp`/`baseSourceNodeId` — restoring it standalone would
  // leave older images referenced by (fully-included) metadata rows missing,
  // since their blobs predate the watermark and were never re-included here.
  incremental?: {
    since: string
    baseBackupTimestamp?: string
    baseSourceNodeId?: string
  }

  // Statistics
  stats: {
    totalRecords: number
    totalTables: number
    businessRecords: number
    deviceRecords: number
    uncompressedSize: number
  }

  // Schema version
  schemaVersion: string

  // Checksums for integrity
  checksums: {
    businessData: string
    deviceData?: string
  }

  // Legacy fields (for compatibility)
  includeAuditLogs: boolean
  includeBusinessData: boolean
  note: string
}

export interface BackupData {
  metadata: BackupMetadata
  businessData: {
    [key: string]: any
  }
  deviceData?: {
    [key: string]: any
  }
}

/**
 * Deterministic per-machine identifier recorded on every backup's metadata
 * (`sourceNodeId`) — used by restore-clean.ts's same-device-restore
 * detection. Previously looked up a `SyncNodes` row (removed along with the
 * rest of the legacy peer-sync system — see
 * ai-contexts/project-plans/review/projectplan-NOTKT-remove-legacy-sync-service-2026-09-12.md);
 * hostname+platform alone is simpler and, unlike the old fallback path, is
 * actually stable across calls on the same machine (no random suffix).
 * Must match restore-clean.ts's identical helper.
 */
function getCurrentNodeId(): string {
  return `node-${os.platform()}-${os.hostname()}`
}

/**
 * Hashes or sizes one backup record without ever running `JSON.stringify`
 * on a `Buffer` field (an image's raw bytea bytes). `JSON.stringify` turns
 * a Buffer into `{"type":"Buffer","data":[b,b,b,...]}` — one JSON number
 * *per byte* — so even a single large image can overflow V8's max string
 * length on its own, independent of how many other records exist. Walking
 * each record's own fields and feeding Buffer values in directly (as raw
 * bytes to the hash, or their real `.length` for size) avoids ever
 * expanding binary data into text form at all.
 */
function forEachFieldOf(item: any, onString: (s: string) => void, onBuffer: (b: Buffer) => void) {
  if (item && typeof item === 'object' && !Buffer.isBuffer(item) && !Array.isArray(item)) {
    for (const key of Object.keys(item)) {
      onString(key)
      const value = item[key]
      if (Buffer.isBuffer(value)) {
        onBuffer(value)
      } else if (value !== undefined) {
        onString(JSON.stringify(value))
      }
    }
  } else {
    onString(JSON.stringify(item))
  }
}

/**
 * Helper: Generate checksum for data
 *
 * Hashes incrementally, one top-level key (and one array item at a time)
 * instead of `JSON.stringify(data)` on the whole backup object at once —
 * see `forEachFieldOf`'s comment for why even one array item can't safely
 * go through `JSON.stringify` either once a Buffer field is involved.
 */
function generateChecksum(data: any): string {
  const hash = crypto.createHash('sha256')
  for (const key of Object.keys(data)) {
    hash.update(key)
    const value = data[key]
    if (Array.isArray(value)) {
      for (const item of value) {
        forEachFieldOf(item, s => hash.update(s), b => hash.update(b))
      }
    } else if (value !== undefined) {
      forEachFieldOf(value, s => hash.update(s), b => hash.update(b))
    }
  }
  return hash.digest('hex')
}

/**
 * Estimates a JSON payload's serialized byte size without ever building the
 * whole thing (or even one Buffer-containing record) as a JSON string —
 * same reasoning as `generateChecksum` above. This is a size *estimate*
 * used for display/logging (a few bytes short per item from the missing
 * `,`/`[`/`]` structural characters between them, and Buffer fields are
 * counted at their raw byte length rather than their much larger
 * JSON-array-of-numbers form), not the actual bytes written to the backup
 * file, which uses a more compact base64 encoding for bytea columns.
 */
function estimateJsonByteSize(data: any): number {
  let total = 0
  const onString = (s: string) => { total += Buffer.byteLength(s, 'utf8') }
  const onBuffer = (b: Buffer) => { total += b.length }
  for (const key of Object.keys(data)) {
    total += Buffer.byteLength(key, 'utf8')
    const value = data[key]
    if (value === undefined) continue
    if (Array.isArray(value)) {
      for (const item of value) {
        forEachFieldOf(item, onString, onBuffer)
      }
    } else {
      forEachFieldOf(value, onString, onBuffer)
    }
  }
  return total
}

/**
 * Helper: Count records in data object
 */
function countRecords(data: any): number {
  let count = 0
  for (const key in data) {
    if (Array.isArray(data[key])) {
      count += data[key].length
    }
  }
  return count
}

/**
 * Helper: Count tables in data object
 */
function countTables(data: any): number {
  let count = 0
  for (const key in data) {
    if (Array.isArray(data[key]) && data[key].length > 0) {
      count++
    }
  }
  return count
}

/**
 * Create a clean backup without nested relations
 * All data is stored flat - relations are handled through foreign keys
 */
export async function createCleanBackup(
  prisma: PrismaClient,
  options: {
    backupType?: 'full' | 'business-specific' | 'full-device'
    includeAuditLogs?: boolean
    includeDemoData?: boolean
    includeBusinessData?: boolean
    includeDeviceData?: boolean
    businessId?: string
    auditLogLimit?: number
    createdBy?: string
    /** Incremental watermark (Phase 5, MBM-294 §3.5) — ISO date string. When
     * set, only Images rows created after this are included; every other
     * table stays a full snapshot. Pass the base full backup's own
     * `metadata.timestamp`/`sourceNodeId` too so restore can verify this
     * incremental is being applied on top of the right base. */
    since?: string
    baseBackupTimestamp?: string
    baseSourceNodeId?: string
    /** Used only by writeCleanBackupStream (below) — skips fetching Images
     * blob data into memory (the actual size/memory driver, MBM-294) and
     * instead returns the deduplicated set of needed image IDs on
     * `businessData.__imageIdsNeeded`, so the caller can fetch+stream them
     * in paginated batches directly to disk instead of holding every image
     * buffer in memory at once. Also skips the checksum/size stringify
     * pass, since the streaming writer computes both from the real output. */
    skipImageBuffers?: boolean
    /** MBM-384: recorded in the metadata; restore refuses it elsewhere */
    organization?: { id: string; slug: string; name: string; databaseName?: string }
    /** MBM-393: the organization's backup seal key; used for the seal, never written to the file */
    sealKey?: string
  } = {}
): Promise<BackupData> {
  const {
    backupType = 'full',
    includeAuditLogs = false,
    includeDemoData = false,
    includeBusinessData = true,
    includeDeviceData = false,
    since,
    baseBackupTimestamp,
    baseSourceNodeId,
    skipImageBuffers = false,
    businessId,
    auditLogLimit = 1000,
    createdBy
  } = options

  const timestamp = new Date().toISOString()
  const currentNodeId = getCurrentNodeId()

  // Initialize business data container
  const businessData: any = {}

  // Build business filter
  let businessFilter: any

  if (businessId) {
    // Business-specific backup: include only this business (ignore demo filter)
    businessFilter = { id: businessId }
  } else {
    // Full backup: filter demo data if needed
    businessFilter = includeDemoData ? {} : { isDemo: false }
  }

  // 0. System settings (global)
  businessData.systemSettings = await prisma.systemSettings.findMany()

  // 1. Core business and user data (NO INCLUDES)
  businessData.businesses = await prisma.businesses.findMany({
    where: businessFilter
  })

  const businessIds = businessData.businesses.map((b: any) => b.id)

  // For business-specific backups, also get related users
  // (users who are members of this business)
  let userIds: string[] = []

  if (businessId) {
    // Get all users who are members of this specific business
    const memberships = await prisma.businessMemberships.findMany({
      where: { businessId: { in: businessIds } },
      select: { userId: true }
    })
    userIds = [...new Set(memberships.map(m => m.userId))]
  }
  const businessTypes = [...new Set(businessData.businesses.map((b: any) => b.type))]

  // 2. Users
  if (businessId) {
    // Business-specific: only users who are members of this business
    businessData.users = await prisma.users.findMany({
      where: { id: { in: userIds } }
    })
  } else {
    // Full backup: include ALL users (they are system/seed data)
    businessData.users = await prisma.users.findMany()
  }

  // 3. Accounts
  if (businessId) {
    // Business-specific: only accounts for users in this business
    businessData.accounts = await prisma.accounts.findMany({
      where: { userId: { in: userIds } }
    })
  } else {
    // Full backup: include all accounts
    businessData.accounts = await prisma.accounts.findMany()
  }

  // 4. Business memberships
  businessData.businessMemberships = await prisma.businessMemberships.findMany({
    where: {
      businessId: { in: businessIds }
    }
  })

  // 5. Employees and HR data
  businessData.employees = await prisma.employees.findMany({
    where: {
      primaryBusinessId: { in: businessIds }
    }
  })

  // Collect all image IDs to back up:
  // 1. Employee profile photos
  const employeeImageIds = (businessData.employees as any[])
    .map((e: any) => e.profilePhotoUrl)
    .filter((url: any) => typeof url === 'string' && url.startsWith('/api/images/'))
    .map((url: string) => url.replace('/api/images/', ''))

  // 2. Business logo images (umbrella business logoImageId)
  const logoImageIds = (businessData.businesses as any[])
    .map((b: any) => b.logoImageId)
    .filter((id: any) => typeof id === 'string' && id.length > 0)

  const allImageIds = [...new Set([...employeeImageIds, ...logoImageIds])]

  // Incremental watermark (Phase 5, MBM-294 §3.5) — Images is the size
  // driver (bytea blobs), so this is the one table actually worth
  // watermark-filtering; every other table below stays a full snapshot.
  const sinceDate = since ? new Date(since) : undefined

  // Prisma returns Bytes as Uint8Array which JSON.stringify turns into {"0":255,"1":216,...}
  // Converting to Buffer ensures it serializes as {type:"Buffer",data:[...]} which is safe to restore
  businessData.images = skipImageBuffers || allImageIds.length === 0
    ? []
    : (await prisma.images.findMany({
        where: { id: { in: allImageIds }, ...(sinceDate ? { createdAt: { gt: sinceDate } } : {}) }
      })).map((img: any) => ({
        ...img,
        data: Buffer.from(img.data)
      }))

  businessData.employeeContracts = await prisma.employeeContracts.findMany({
    where: {
      primaryBusinessId: { in: businessIds }
    }
  })

  businessData.employeeBusinessAssignments = await prisma.employeeBusinessAssignments.findMany({
    where: {
      businessId: { in: businessIds }
    }
  })

  businessData.employeeBenefits = await prisma.employeeBenefits.findMany({
    where: {
      employees: {
        primaryBusinessId: { in: businessIds }
      }
    }
  })

  businessData.employeeAllowances = await prisma.employeeAllowances.findMany({
    where: {
      employees_employee_allowances_employeeIdToemployees: {
        primaryBusinessId: { in: businessIds }
      }
    }
  })

  businessData.employeeBonuses = await prisma.employeeBonuses.findMany({
    where: {
      employees_employee_bonuses_employeeIdToemployees: {
        primaryBusinessId: { in: businessIds }
      }
    }
  })

  businessData.employeeDeductions = await prisma.employeeDeductions.findMany({
    where: {
      employees_employee_deductions_employeeIdToemployees: {
        primaryBusinessId: { in: businessIds }
      }
    }
  })

  businessData.employeeLoans = await prisma.employeeLoans.findMany({
    where: {
      employees_employee_loans_employeeIdToemployees: {
        primaryBusinessId: { in: businessIds }
      }
    }
  })

  businessData.employeeSalaryIncreases = await prisma.employeeSalaryIncreases.findMany({
    where: {
      employees_employee_salary_increases_employeeIdToemployees: {
        primaryBusinessId: { in: businessIds }
      }
    }
  })

  businessData.leavePolicies = await prisma.leavePolicies.findMany()

  businessData.employeeLeaveRequests = await prisma.employeeLeaveRequests.findMany({
    where: {
      employees_employee_leave_requests_employeeIdToemployees: {
        primaryBusinessId: { in: businessIds }
      }
    }
  })

  businessData.employeeLeaveBalance = await prisma.employeeLeaveBalance.findMany({
    where: {
      employees: {
        primaryBusinessId: { in: businessIds }
      }
    }
  })

  businessData.employeeAttendance = await prisma.employeeAttendance.findMany({
    where: {
      employees: {
        primaryBusinessId: { in: businessIds }
      }
    }
  })

  businessData.employeeTimeTracking = await prisma.employeeTimeTracking.findMany({
    where: {
      employees: {
        primaryBusinessId: { in: businessIds }
      }
    }
  })

  businessData.employeeLoginLog = await prisma.employeeLoginLog.findMany({
    where: {
      employees: {
        primaryBusinessId: { in: businessIds }
      }
    }
  })

  businessData.externalClockIn = businessId
    ? await prisma.externalClockIn.findMany({ where: { businessId: { in: businessIds } } })
    : await prisma.externalClockIn.findMany()

  businessData.disciplinaryActions = await prisma.disciplinaryActions.findMany({
    where: {
      employees_disciplinary_actions_employeeIdToemployees: {
        primaryBusinessId: { in: businessIds }
      }
    }
  })

  businessData.employeeDeductionPayments = await prisma.employeeDeductionPayments.findMany({
    where: {
      employee_deductions: {
        employees_employee_deductions_employeeIdToemployees: {
          primaryBusinessId: { in: businessIds }
        }
      }
    }
  })

  businessData.employeeLoanPayments = await prisma.employeeLoanPayments.findMany({
    where: {
      employee_loans: {
        employees_employee_loans_employeeIdToemployees: {
          primaryBusinessId: { in: businessIds }
        }
      }
    }
  })

  businessData.contractBenefits = await prisma.contractBenefits.findMany({
    where: {
      employee_contracts: {
        primaryBusinessId: { in: businessIds }
      }
    }
  })

  businessData.contractRenewals = await prisma.contractRenewals.findMany({
    where: {
      employee_contracts_contract_renewals_originalContractIdToemployee_contracts: {
        primaryBusinessId: { in: businessIds }
      }
    }
  })

  // 6. Business data (if included)
  if (includeBusinessData) {
    businessData.businessProducts = await prisma.businessProducts.findMany({
      where: { businessId: { in: businessIds } }
    })

    businessData.productVariants = await prisma.productVariants.findMany({
      where: {
        business_products: {
          businessId: { in: businessIds }
        }
      }
    })

    businessData.productImages = await prisma.productImages.findMany({
      where: {
        business_products: {
          businessId: { in: businessIds }
        }
      }
    })

    businessData.productAttributes = await prisma.productAttributes.findMany({
      where: {
        business_products: {
          businessId: { in: businessIds }
        }
      }
    })

    // Include ALL product barcodes (they're seed/system data, no isDemo flag)
    businessData.productBarcodes = await prisma.productBarcodes.findMany()

    businessData.businessStockMovements = await prisma.businessStockMovements.findMany({
      where: { businessId: { in: businessIds } }
    })

    // Business categories - include business-specific ones AND all system-wide defaults
    businessData.businessCategories = await prisma.businessCategories.findMany({
      where: {
        OR: [
          { businessId: { in: businessIds } }, // Business-specific categories
          { businessId: null } // All system-wide/default categories (regardless of businessType)
        ]
      }
    })

    // Business suppliers - include business-specific ones AND all system-wide defaults
    businessData.businessSuppliers = await prisma.businessSuppliers.findMany({
      where: {
        OR: [
          { businessId: { in: businessIds } }, // Business-specific suppliers
          { businessId: null } // All system-wide/default suppliers (regardless of businessType)
        ]
      }
    })

    businessData.businessCustomers = await prisma.businessCustomers.findMany({
      where: { businessId: { in: businessIds } }
    })

    businessData.businessBrands = await prisma.businessBrands.findMany({
      where: { businessId: { in: businessIds } }
    })

    businessData.businessLocations = await prisma.businessLocations.findMany({
      where: { businessId: { in: businessIds } }
    })

    businessData.businessAccounts = await prisma.businessAccounts.findMany({
      where: { businessId: { in: businessIds } }
    })

    businessData.businessOrders = await prisma.businessOrders.findMany({
      where: { businessId: { in: businessIds } }
    })

    businessData.businessOrderItems = await prisma.businessOrderItems.findMany({
      where: {
        business_orders: {
          businessId: { in: businessIds }
        }
      }
    })

    businessData.businessTransactions = await prisma.businessTransactions.findMany({
      where: { businessId: { in: businessIds } }
    })

    businessData.customerLaybys = await prisma.customerLayby.findMany({
      where: {
        customer: {
          businessId: { in: businessIds }
        }
      }
    })

    businessData.customerLaybyPayments = await prisma.customerLaybyPayment.findMany({
      where: {
        layby: {
          customer: {
            businessId: { in: businessIds }
          }
        }
      }
    })

    // MBM-405: customer item requests (wish list) + their customers + status history
    businessData.customerItemRequests = await prisma.customerItemRequests.findMany({
      where: { businessId: { in: businessIds } }
    })
    businessData.customerItemRequestDemands = await prisma.customerItemRequestDemands.findMany({
      where: { request: { businessId: { in: businessIds } } }
    })
    businessData.customerItemRequestHistory = await prisma.customerItemRequestHistory.findMany({
      where: { request: { businessId: { in: businessIds } } }
    })

    // 30. Promo Campaigns and Customer Rewards
    businessData.promoCampaigns = await prisma.promoCampaigns.findMany({
      where: { businessId: { in: businessIds } }
    })

    businessData.customerRewards = await prisma.customerRewards.findMany({
      where: { businessId: { in: businessIds } }
    })

    // Free menu samples + return-purchase offers (MBM-329)
    businessData.sampleOffers = await prisma.sampleOffers.findMany({
      where: { businessId: { in: businessIds } }
    })
    businessData.sampleOfferPromoItems = await prisma.sampleOfferPromoItems.findMany({
      where: { offer: { businessId: { in: businessIds } } }
    })
    businessData.sampleOfferSubstitutions = await prisma.sampleOfferSubstitutions.findMany({
      where: { offer: { businessId: { in: businessIds } } }
    })

    // Farm Control camera ↔ business assignments (MBM-331). The integration
    // settings themselves (farmControlIntegrations) are deliberately NOT backed
    // up: each MBM server has its own Farm Control integration and signing key,
    // so restoring one server's connection onto another would be wrong.
    businessData.farmControlCameraBusinesses = await prisma.farmControlCameraBusinesses.findMany({
      where: { businessId: { in: businessIds } }
    })

    // Coupons
    businessData.coupons = await prisma.coupons.findMany({
      where: { businessId: { in: businessIds } }
    })

    businessData.couponUsages = await prisma.couponUsages.findMany({
      where: { coupons: { businessId: { in: businessIds } } }
    })

    // Meal Program
    businessData.mealProgramParticipants = await prisma.mealProgramParticipants.findMany({
      where: { businessId: { in: businessIds } }
    })

    businessData.mealProgramEligibleItems = await prisma.mealProgramEligibleItems.findMany({
      where: { businessId: { in: businessIds } }
    })

    businessData.mealProgramTransactions = await prisma.mealProgramTransactions.findMany({
      where: { businessId: { in: businessIds } }
    })
  }

  // 7. Inventory system
  businessData.inventoryDomains = await prisma.inventoryDomains.findMany()

  businessData.inventorySubcategories = await prisma.inventorySubcategories.findMany()

  // 8. Expense management
  businessData.expenseDomains = await prisma.expenseDomains.findMany()

  businessData.expenseCategories = await prisma.expenseCategories.findMany()

  businessData.expenseSubcategories = await prisma.expenseSubcategories.findMany()

  businessData.expenseSubSubcategories = await prisma.expenseSubSubcategories.findMany()

  // 8b. Supplier / contractor / payee category reference data
  businessData.supplierCategoryGroups = await prisma.supplierCategoryGroups.findMany()
  businessData.supplierCategories = await prisma.supplierCategories.findMany()
  businessData.contractorCategoryGroups = await prisma.contractorCategoryGroups.findMany()
  businessData.contractorCategories = await prisma.contractorCategories.findMany()
  businessData.payeeCategoryGroups = await prisma.payeeCategoryGroups.findMany()
  businessData.payeeCategories = await prisma.payeeCategories.findMany()

  // Get user IDs for expense account filtering (need this before querying expense accounts)
  // For full backups: all users. For business-specific: only member users
  userIds = businessData.users.map((u: any) => u.id)

  // 8. Expense accounts and transactions
  // For FULL backups: Include ALL expense accounts (generic, system, and business-specific)
  // These don't have isDemo flag, so back up everything
  businessData.expenseAccounts = await prisma.expenseAccounts.findMany()

  // Grants (access control per expense account)
  businessData.expenseAccountGrants = await prisma.expenseAccountGrants.findMany()

  // Personal deposit sources (reference table for personal expense accounts)
  businessData.personalDepositSources = await prisma.personalDepositSources.findMany()

  // Lenders and loans
  businessData.expenseAccountLenders = await prisma.expenseAccountLenders.findMany()
  businessData.expenseAccountLoans = await prisma.expenseAccountLoans.findMany()

  // Include ALL deposits (including generic ones with sourceBusinessId=null)
  businessData.expenseAccountDeposits = await prisma.expenseAccountDeposits.findMany()

  // Business transfer ledger (cross-business transfers, must come before payments)
  businessData.businessTransferLedger = await prisma.businessTransferLedger.findMany()

  // Include ALL payments (including generic ones with payeeBusinessId=null)
  businessData.expenseAccountPayments = await prisma.expenseAccountPayments.findMany()

  // MBM-403: borrowing between a business's own accounts (internal loans + repayments)
  businessData.internalLoans = await prisma.internalLoans.findMany()
  businessData.internalLoanRepayments = await prisma.internalLoanRepayments.findMany()

  // businessId is nullable here too (MBM-304 follow-up audit) — same OR-null fix.
  businessData.expensePaymentVouchers = await prisma.expensePaymentVouchers.findMany({
    where: { OR: [{ businessId: { in: businessIds } }, { businessId: null }] }
  })

  // Receipts attached to expense payments (proof of spend documents)
  businessData.expensePaymentReceipts = await prisma.expensePaymentReceipts.findMany({
    where: {
      expensePayment: {
        expenseAccount: {
          OR: [
            { businessId: { in: businessIds } },
            { businessId: null }
          ]
        }
      }
    }
  })

  // Advance receipt review workflow (MBM-262 Phase D)
  businessData.expensePaymentReceiptReviews = await (prisma as any).expensePaymentReceiptReviews.findMany({
    where: {
      expensePayment: {
        expenseAccount: {
          OR: [
            { businessId: { in: businessIds } },
            { businessId: null }
          ]
        }
      }
    }
  })

  // 9. Payroll system
  // Payroll tax reference tables (global — no businessId filter needed)
  businessData.payeTaxBrackets = await prisma.payeTaxBrackets.findMany()
  businessData.payrollTaxConstants = await prisma.payrollTaxConstants.findMany()

  businessData.payrollPeriods = await prisma.payrollPeriods.findMany({
    where: {
      businessId: { in: businessIds }
    }
  })

  businessData.payrollEntries = await prisma.payrollEntries.findMany({
    where: {
      payroll_periods: {
        businessId: { in: businessIds }
      }
    }
  })

  businessData.payrollEntryBenefits = await prisma.payrollEntryBenefits.findMany({
    where: {
      payroll_entries: {
        payroll_periods: {
          businessId: { in: businessIds }
        }
      }
    }
  })

  businessData.payrollExports = await prisma.payrollExports.findMany({
    where: {
      payroll_periods: {
        businessId: { in: businessIds }
      }
    }
  })

  businessData.payrollAdjustments = await prisma.payrollAdjustments.findMany({
    where: {
      payroll_entries: {
        payroll_periods: {
          businessId: { in: businessIds }
        }
      }
    }
  })

  businessData.payrollAccounts = await prisma.payrollAccounts.findMany({
    where: {
      OR: [
        { businessId: { in: businessIds } },  // Business-specific accounts
        { businessId: null }                  // Global/system accounts
      ]
    }
  })

  // 10. Personal finance
  // Note: userIds already defined earlier for expense accounts

  businessData.personalBudgets = await prisma.personalBudgets.findMany({
    where: {
      userId: { in: userIds }
    }
  })

  businessData.personalExpenses = await prisma.personalExpenses.findMany({
    where: {
      userId: { in: userIds }
    }
  })

  businessData.fundSources = await prisma.fundSources.findMany({
    where: {
      userId: { in: userIds }
    }
  })

  // 11. Projects and construction
  // Projects.businessId is nullable (canCreatePersonalProjects — a project
  // not tied to any business) — same OR-null requirement as vehicles below;
  // found via the same audit that caught the vehicle sub-table bug (MBM-304
  // follow-up). Confirmed against real data: 1 project existed, 0 were ever
  // backed up.
  const projectBusinessScope = { OR: [{ businessId: { in: businessIds } }, { businessId: null }] }

  businessData.projects = await prisma.projects.findMany({
    where: projectBusinessScope
  })

  businessData.projectStages = await prisma.projectStages.findMany({
    where: {
      projects: projectBusinessScope
    }
  })

  businessData.projectContractors = await prisma.projectContractors.findMany({
    where: {
      projects: projectBusinessScope
    }
  })

  businessData.projectTransactions = await prisma.projectTransactions.findMany({
    where: {
      projects: projectBusinessScope
    }
  })

  // Construction projects don't have businessId - include all
  businessData.constructionProjects = await prisma.constructionProjects.findMany()

  businessData.constructionExpenses = await prisma.constructionExpenses.findMany()

  businessData.stageContractorAssignments = await prisma.stageContractorAssignments.findMany()

  // 12. Vehicle fleet management
  // Include vehicles with null businessId (shared/unassigned vehicles) alongside business-specific ones
  businessData.vehicles = await prisma.vehicles.findMany({
    where: {
      OR: [
        { businessId: { in: businessIds } },
        { businessId: null }
      ]
    }
  })

  // VehicleDrivers don't have direct business relation - include all
  businessData.vehicleDrivers = await prisma.vehicleDrivers.findMany()

  // Business-specific expenses + generic ones with businessId=null. Was
  // previously an unscoped findMany() with no where clause at all, which
  // pulled every business's vehicle expenses into every backup regardless
  // of the businessId filter - the comment's stated intent (this business's
  // + generic) never matched what the query actually did.
  businessData.vehicleExpenses = await prisma.vehicleExpenses.findMany({
    where: { OR: [{ businessId: { in: businessIds } }, { businessId: null }] }
  })

  // Every vehicle sub-table below reaches its business scope only through
  // the parent vehicle's businessId — same relation `vehicles` itself is
  // scoped by (line ~863), which already includes `businessId: null`
  // (shared/unassigned vehicles, the norm for vehicles created against a
  // userId instead of a business). These queries were missing that OR
  // branch: a vehicle with a null businessId can never match `{ in:
  // businessIds }`, so every one of its licenses, maintenance records,
  // trips, exemptions, etc. was silently excluded from every backup ever
  // taken — confirmed against a real production backup (10 vehicles
  // present, 0 licenses, despite a known-existing license record).
  const vehicleBusinessScope = { OR: [{ businessId: { in: businessIds } }, { businessId: null }] }

  businessData.vehicleLicenses = await prisma.vehicleLicenses.findMany({
    where: {
      vehicles: vehicleBusinessScope
    }
  })

  businessData.vehicleMaintenanceRecords = await prisma.vehicleMaintenanceRecords.findMany({
    where: {
      vehicles: vehicleBusinessScope
    }
  })

  businessData.vehicleMaintenanceServices = await prisma.vehicleMaintenanceServices.findMany({
    where: {
      vehicle_maintenance_records: {
        vehicles: vehicleBusinessScope
      }
    }
  })

  businessData.vehicleMaintenanceServiceExpenses = await prisma.vehicleMaintenanceServiceExpenses.findMany({
    where: {
      vehicle_maintenance_services: {
        vehicle_maintenance_records: {
          vehicles: vehicleBusinessScope
        }
      }
    }
  })

  businessData.vehicleTrips = await prisma.vehicleTrips.findMany({
    where: {
      vehicles: vehicleBusinessScope
    }
  })

  businessData.vehicleReimbursements = await prisma.vehicleReimbursements.findMany({
    where: {
      vehicles: vehicleBusinessScope
    }
  })

  businessData.driverAuthorizations = await prisma.driverAuthorizations.findMany({
    where: {
      vehicles: vehicleBusinessScope
    }
  })

  // Vehicle Renewal Receipts & Exemptions
  businessData.vehicleRenewalReceipts = await prisma.vehicleRenewalReceipts.findMany({
    where: { vehicles: vehicleBusinessScope }
  })

  businessData.vehicleExemptions = await prisma.vehicleExemptions.findMany({
    where: { vehicles: vehicleBusinessScope }
  })

  // MBM-305: vehicle licensing status change history — scoped via the
  // parent vehicle, same as every other vehicle sub-table above.
  businessData.vehicleStatusHistory = await prisma.vehicleStatusHistory.findMany({
    where: { vehicles: vehicleBusinessScope }
  })

  // Issuing Authorities — global lookup table, no business scope
  businessData.issuingAuthorities = await prisma.issuingAuthorities.findMany()

  // MBM-305: retirement-reason lookup table — global, no business scope,
  // same as issuingAuthorities above.
  businessData.vehicleRetirementReasons = await prisma.vehicleRetirementReasons.findMany()

  // Vehicle Service business type (MBM-262)
  businessData.vehicleServiceLabourRates = await (prisma as any).vehicleServiceLabourRates.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.vehicleServiceContractors = await (prisma as any).vehicleServiceContractors.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.vehicleServiceJobs = await (prisma as any).vehicleServiceJobs.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.vehicleServiceTasks = await (prisma as any).vehicleServiceTasks.findMany({
    where: { job: { businessId: { in: businessIds } } }
  })
  businessData.vehicleServiceContractorSkills = await (prisma as any).vehicleServiceContractorSkills.findMany({
    where: { contractor: { businessId: { in: businessIds } } }
  })
  businessData.vehicleServiceContractorServices = await (prisma as any).vehicleServiceContractorServices.findMany({
    where: { contractor: { businessId: { in: businessIds } } }
  })
  businessData.vehicleServiceContractorPayouts = await (prisma as any).vehicleServiceContractorPayouts.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.vehicleServiceContractorPayoutItems = await (prisma as any).vehicleServiceContractorPayoutItems.findMany({
    where: { payout: { businessId: { in: businessIds } } }
  })
  businessData.vehicleServicePartsRequests = await (prisma as any).vehicleServicePartsRequests.findMany({
    where: { job: { businessId: { in: businessIds } } }
  })
  businessData.vehicleServiceJobParts = await (prisma as any).vehicleServiceJobParts.findMany({
    where: { job: { businessId: { in: businessIds } } }
  })
  businessData.vehiclePartCompatibility = await (prisma as any).vehiclePartCompatibility.findMany({
    where: { product: { businessId: { in: businessIds } } }
  })

  // 13. Restaurant/Menu data
  businessData.menuItems = await prisma.menuItems.findMany()

  businessData.menuCombos = await prisma.menuCombos.findMany({
    where: {
      businessId: { in: businessIds }
    }
  })

  businessData.menuComboItems = await prisma.menuComboItems.findMany({
    where: {
      menu_combos: {
        businessId: { in: businessIds }
      }
    }
  })

  businessData.menuPromotions = await prisma.menuPromotions.findMany({
    where: {
      businessId: { in: businessIds }
    }
  })

  // 14. Orders (universal)
  businessData.orders = await prisma.orders.findMany()

  businessData.orderItems = await prisma.orderItems.findMany()

  // 15. Supplier products
  businessData.supplierProducts = await prisma.supplierProducts.findMany()

  // Inventory transfers (inter-business stock movements)
  businessData.inventoryTransfers = await prisma.inventoryTransfers.findMany({
    where: {
      OR: [
        { sourceBusinessId: { in: businessIds } },
        { targetBusinessId: { in: businessIds } }
      ]
    }
  })
  businessData.inventoryTransferItems = await prisma.inventoryTransferItems.findMany({
    where: {
      transfer: {
        OR: [
          { sourceBusinessId: { in: businessIds } },
          { targetBusinessId: { in: businessIds } }
        ]
      }
    }
  })

  // 16. Persons
  businessData.persons = await prisma.persons.findMany()

  // 17. Project types
  businessData.projectTypes = await prisma.projectTypes.findMany()

  // 18. Inter-business loans
  businessData.interBusinessLoans = await prisma.interBusinessLoans.findMany({
    where: {
      OR: [
        { lenderBusinessId: { in: businessIds } },
        { borrowerBusinessId: { in: businessIds } }
      ]
    }
  })

  businessData.loanTransactions = await prisma.loanTransactions.findMany({
    where: {
      inter_business_loans: {
        OR: [
          { lenderBusinessId: { in: businessIds } },
          { borrowerBusinessId: { in: businessIds } }
        ]
      }
    }
  })

  // 19. Reference data (global)
  businessData.emojiLookup = await prisma.emojiLookup.findMany()
  businessData.jobTitles = await prisma.jobTitles.findMany()
  businessData.compensationTypes = await prisma.compensationTypes.findMany()
  businessData.benefitTypes = await prisma.benefitTypes.findMany()
  businessData.idFormatTemplates = await prisma.idFormatTemplates.findMany()
  businessData.driverLicenseTemplates = await prisma.driverLicenseTemplates.findMany()
  businessData.permissionTemplates = await prisma.permissionTemplates.findMany()

  // 20. System data
  businessData.seedDataTemplates = await prisma.seedDataTemplates.findMany()

  // 21. WiFi Portal - ESP32 System (6 tables) - NEW
  // First get business token menu items to find which token configs are used
  businessData.businessTokenMenuItems = await prisma.businessTokenMenuItems.findMany({
    where: { businessId: { in: businessIds } }
  })

  // Get token configurations (global catalog — back up ALL, not just referenced ones)
  // Filtering by usage would silently drop configs not yet linked to any businessTokenMenuItems
  businessData.tokenConfigurations = await prisma.tokenConfigurations.findMany()

  // Get WiFi tokens for businesses
  businessData.wifiTokens = await prisma.wifiTokens.findMany({
    where: { businessId: { in: businessIds } }
  })

  // Get WiFi token devices for business tokens
  const wifiTokenIds = businessData.wifiTokens.map((t: any) => t.id)
  businessData.wifiTokenDevices = await prisma.wifiTokenDevices.findMany({
    where: { wifiTokenId: { in: wifiTokenIds } }
  })

  businessData.wifiTokenSales = await prisma.wifiTokenSales.findMany({
    where: {
      businessId: { in: businessIds }
    }
  })

  // businessTokenMenuItems already fetched above (needed for tokenConfigIds)

  // businessId is nullable here too (MBM-304 follow-up audit) — same OR-null fix.
  businessData.wiFiUsageAnalytics = await prisma.wiFiUsageAnalytics.findMany({
    where: { OR: [{ businessId: { in: businessIds } }, { businessId: null }] }
  })

  // 22. WiFi Portal - R710 System (10 tables) - NEW
  businessData.r710DeviceRegistry = await prisma.r710DeviceRegistry.findMany()

  businessData.r710BusinessIntegrations = await prisma.r710BusinessIntegrations.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.r710Wlans = await prisma.r710Wlans.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.r710TokenConfigs = await prisma.r710TokenConfigs.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.r710Tokens = await prisma.r710Tokens.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.r710TokenSales = await prisma.r710TokenSales.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.r710DeviceTokens = await prisma.r710DeviceTokens.findMany()

  businessData.r710BusinessTokenMenuItems = await prisma.r710BusinessTokenMenuItems.findMany({
    where: { businessId: { in: businessIds } }
  })

  // Was previously an unscoped findMany() with no where clause, unlike
  // every sibling r710* table above it - pulled every business's sync logs
  // into every backup regardless of the businessId filter.
  businessData.r710SyncLogs = await prisma.r710SyncLogs.findMany({
    where: { businessId: { in: businessIds } }
  })

  // R710 remote agent support (MBM-272) — no businessId, scoped via r710DeviceRegistry (already unscoped above)
  businessData.r710RemoteAgents = await (prisma as any).r710RemoteAgents.findMany()
  businessData.r710AgentRequestLog = await (prisma as any).r710AgentRequestLog.findMany()

  // Workstation Agents & Remote Printing (MBM-275/283)
  businessData.workstationAgents = await (prisma as any).workstationAgents.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.scaleDeviceConfigs = await (prisma as any).scaleDeviceConfigs.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.workstationAgentRequestLog = await (prisma as any).workstationAgentRequestLog.findMany({
    where: { workstation_agent: { businessId: { in: businessIds } } }
  })
  businessData.qzPrinterConfigs = await (prisma as any).qzPrinterConfigs.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.printTerminals = await (prisma as any).printTerminals.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 23. Barcode Management System (6 tables) - NEW
  // NetworkPrinters is device-level (has nodeId, not businessId) - include all
  businessData.networkPrinters = await prisma.networkPrinters.findMany()

  businessData.defaultReceiptPrinterConfigs = await (prisma as any).defaultReceiptPrinterConfigs.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.barcodeTemplates = await prisma.barcodeTemplates.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.barcodePrintJobs = await prisma.barcodePrintJobs.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.barcodeInventoryItems = await prisma.barcodeInventoryItems.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.printJobs = await prisma.printJobs.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.reprintLog = await prisma.reprintLog.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 24. Security & Access Control (3 tables) - NEW
  businessData.permissions = await prisma.permissions.findMany()

  businessData.userPermissions = await prisma.userPermissions.findMany({
    where: { userId: { in: userIds } }
  })

  businessData.macAclEntry = await prisma.macAclEntry.findMany()

  // 25. Portal Integrations - NEW
  businessData.portalIntegrations = await prisma.portalIntegrations.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 26. SKU Sequences - NEW
  businessData.skuSequences = await prisma.sku_sequences.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 27. Payroll Account Transactions - NEW
  // Include deposits/payments for both business-specific and global (null businessId) payroll accounts
  businessData.payrollAccountDeposits = await prisma.payrollAccountDeposits.findMany({
    where: {
      OR: [
        { payroll_accounts: { businessId: { in: businessIds } } },
        { payroll_accounts: { businessId: null } }
      ]
    }
  })

  businessData.payrollAccountPayments = await prisma.payrollAccountPayments.findMany({
    where: {
      OR: [
        { payroll_accounts: { businessId: { in: businessIds } } },
        { payroll_accounts: { businessId: null } }
      ]
    }
  })

  // 28. Product Price Changes (audit trail) - NEW
  businessData.productPriceChanges = await prisma.product_price_changes.findMany()

  // 29. Audit Logs (optional) - NEW
  if (includeAuditLogs) {
    businessData.auditLogs = await prisma.auditLogs.findMany({
      take: auditLogLimit,
      orderBy: { timestamp: 'desc' }
    })
  }

  // 30. Clothing bales
  businessData.clothingBaleCategories = await prisma.clothingBaleCategories.findMany()

  businessData.clothingBales = await prisma.clothingBales.findMany({
    where: { businessId: { in: businessIds } }
  })

  const clothingBaleIds = businessData.clothingBales.map((b: any) => b.id)
  businessData.clothingBaleBogoHistory = await prisma.clothingBaleBogoHistory.findMany({
    where: { baleId: { in: clothingBaleIds } }
  })

  businessData.clothingLabelPrintHistory = await prisma.clothingLabelPrintHistory.findMany({
    where: { baleId: { in: clothingBaleIds } }
  })

  // 31. Outgoing loans (disbursed from expense/payroll accounts)
  businessData.accountOutgoingLoans = await prisma.accountOutgoingLoans.findMany({
    where: { createdBy: { in: userIds } }
  })

  const outgoingLoanIds = businessData.accountOutgoingLoans.map((l: any) => l.id)
  businessData.accountOutgoingLoanPayments = await prisma.accountOutgoingLoanPayments.findMany({
    where: { loanId: { in: outgoingLoanIds } }
  })

  // 32. Payroll slips, ZIMRA remittances, and payment vouchers
  businessData.payrollSlips = await prisma.payrollSlips.findMany({
    where: { payroll_periods: { businessId: { in: businessIds } } }
  })

  businessData.payrollZimraRemittances = await prisma.payrollZimraRemittances.findMany({
    where: { payroll_periods: { businessId: { in: businessIds } } }
  })

  businessData.payrollPaymentVouchers = await prisma.payrollPaymentVouchers.findMany({
    where: {
      payroll_payments: {
        payroll_accounts: {
          OR: [
            { businessId: { in: businessIds } },
            { businessId: null }
          ]
        }
      }
    }
  })

  // 33. Saved reports and customer display ads
  businessData.savedReports = await prisma.savedReports.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.customerDisplayAds = await prisma.customerDisplayAd.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.posTerminalConfigs = await prisma.posTerminalConfig.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 34. Receipt sequences (POS day sequences — composite PK: businessId + date, no id field)
  businessData.receiptSequences = await prisma.receiptSequences.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 35. Supplier payment workflow
  businessData.supplierPaymentRequests = await prisma.supplierPaymentRequests.findMany({
    where: { businessId: { in: businessIds } }
  })
  const supplierPaymentRequestIds = businessData.supplierPaymentRequests.map((r: any) => r.id)
  businessData.supplierPaymentRequestItems = await prisma.supplierPaymentRequestItems.findMany({
    where: { requestId: { in: supplierPaymentRequestIds } }
  })
  businessData.supplierPaymentRequestPartials = await prisma.supplierPaymentRequestPartials.findMany({
    where: { requestId: { in: supplierPaymentRequestIds } }
  })
  businessData.supplierRatings = await prisma.supplierRatings.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 36. Chat
  businessData.chatRooms = await prisma.chatRooms.findMany()
  businessData.chatMessages = await prisma.chatMessages.findMany()
  businessData.chatParticipants = await prisma.chatParticipants.findMany()
  businessData.chatMessageRecipients = await prisma.chatMessageRecipients.findMany()
  businessData.chatMessageDismissals = await prisma.chatMessageDismissals.findMany()
  // MBM-328 — emoji reactions on chat messages
  businessData.chatMessageReactions = await prisma.chatMessageReactions.findMany()

  // MBM-331 — per-user Farm Control link status and camera preferences
  businessData.farmControlUserLinks = await prisma.farmControlUserLinks.findMany({
    where: { userId: { in: userIds } }
  })
  businessData.farmCameraUserPreferences = await prisma.farmCameraUserPreferences.findMany({
    where: { userId: { in: userIds } }
  })
  // MBM-340 — cameras each person paused (🔕) in MBM (MBM-383: was missed)
  businessData.farmCameraAlertPauses = await prisma.farmCameraAlertPauses.findMany({
    where: { userId: { in: userIds } }
  })
  // MBM-360 — per-user "My shortcuts" (pages opened, pinned, hidden)
  businessData.userPageVisits = await prisma.userPageVisits.findMany({
    where: { userId: { in: userIds } }
  })
  // MBM-307/MBM-308+: chat message attachments (PDF/JPEG/PNG/audio/video) —
  // bytea like `images`, but capped per-type and comparatively low-volume,
  // so a plain findMany is fine here rather than the images table's own
  // paginated streaming pass. Buffer.from(...) on `data` for the same
  // reason as images above — Prisma's Bytes/Uint8Array needs that
  // conversion to serialize safely through JSON.stringify.
  // Video is deliberately excluded (images and audio are kept) — videos are
  // the largest files this table can hold (up to 25MB each) and are not
  // essential to preserve across a restore the way documents/photos/voice
  // clips are; excluding them keeps the backup pipeline's size bounded.
  businessData.chatAttachments = (await prisma.chatAttachments.findMany({
    where: { NOT: { mimeType: { startsWith: 'video/' } } },
  }))
    .map((a: any) => ({ ...a, data: Buffer.from(a.data) }))

  // 37. Employee Absences
  businessData.employeeAbsences = await prisma.employeeAbsences.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 38. EOD Payment Batches and Cash Box operations
  businessData.eodPaymentBatches = await prisma.eODPaymentBatch.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.paymentBatchSubmissions = await prisma.paymentBatchSubmissions.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.cashBucketEntries = await prisma.cashBucketEntry.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.groupedEODRuns = await prisma.groupedEODRun.findMany({
    where: { businessId: { in: businessIds } }
  })

  const groupedEODRunIds = businessData.groupedEODRuns.map((r: any) => r.id)
  businessData.groupedEODRunDates = await prisma.groupedEODRunDate.findMany({
    where: { groupedRunId: { in: groupedEODRunIds } }
  })

  // 39. Cash Allocation Reports
  businessData.cashAllocationReports = await prisma.cashAllocationReport.findMany({
    where: { businessId: { in: businessIds } }
  })

  const cashAllocationReportIds = businessData.cashAllocationReports.map((r: any) => r.id)
  businessData.cashAllocationLineItems = await prisma.cashAllocationLineItem.findMany({
    where: { reportId: { in: cashAllocationReportIds } }
  })

  // 40. Eco-Cash Conversions
  businessData.ecocashConversions = await prisma.ecocashConversion.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 40b. Petty Cash
  businessData.pettyCashRequests = await prisma.pettyCashRequests.findMany({
    where: { businessId: { in: businessIds } }
  })

  const pettyCashRequestIds = businessData.pettyCashRequests.map((r: any) => r.id)
  businessData.pettyCashTransactions = await prisma.pettyCashTransaction.findMany({
    where: { requestId: { in: pettyCashRequestIds } }
  })

  businessData.paymentReversalLogs = await prisma.paymentReversalLog.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 41. Per Diem Entries
  businessData.perDiemEntries = await prisma.perDiemEntries.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 42. Business Loans (global — not scoped to a single business)
  businessData.businessLoans = await prisma.businessLoan.findMany()

  const businessLoanIds = businessData.businessLoans.map((l: any) => l.id)
  businessData.businessLoanManagers = await prisma.businessLoanManager.findMany({
    where: { loanId: { in: businessLoanIds } }
  })

  businessData.businessLoanExpenses = await prisma.businessLoanExpense.findMany({
    where: { loanId: { in: businessLoanIds } }
  })

  businessData.businessLoanPreLockRepayments = await prisma.businessLoanPreLockRepayment.findMany({
    where: { loanId: { in: businessLoanIds } }
  })

  businessData.loanWithdrawalRequests = await prisma.loanWithdrawalRequest.findMany({
    where: { loanId: { in: businessLoanIds } }
  })

  // 43. Expense Account Auto Deposits and Business Rent Config
  businessData.expenseAccountAutoDeposits = await prisma.expenseAccountAutoDeposit.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.businessRentConfigs = await prisma.businessRentConfig.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 44. App Notifications
  businessData.appNotifications = await prisma.appNotification.findMany({
    where: { userId: { in: userIds } }
  })

  // 45. Payment Notes (user-scoped reusable note phrases)
  businessData.paymentNotes = await prisma.paymentNotes.findMany({
    where: { userId: { in: userIds } }
  })

  // 46. Chicken Run Management
  businessData.chickenRunSettings = await prisma.chickenRunSettings.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.chickenVaccinationSchedules = await prisma.chickenVaccinationSchedule.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.chickenBatches = await prisma.chickenBatch.findMany({
    where: { businessId: { in: businessIds } }
  })

  const chickenBatchIds = businessData.chickenBatches.map((b: any) => b.id)

  businessData.chickenMortality = await prisma.chickenMortality.findMany({
    where: { batchId: { in: chickenBatchIds } }
  })

  businessData.chickenFeedLogs = await prisma.chickenFeedLog.findMany({
    where: { batchId: { in: chickenBatchIds } }
  })

  businessData.chickenMedicationLogs = await prisma.chickenMedicationLog.findMany({
    where: { batchId: { in: chickenBatchIds } }
  })

  businessData.chickenWeightLogs = await prisma.chickenWeightLog.findMany({
    where: { batchId: { in: chickenBatchIds } }
  })

  businessData.chickenVaccinationLogs = await prisma.chickenVaccinationLog.findMany({
    where: { batchId: { in: chickenBatchIds } }
  })

  businessData.chickenCulling = await prisma.chickenCulling.findMany({
    where: { batchId: { in: chickenBatchIds } }
  })

  const chickenCullingIds = businessData.chickenCulling.map((c: any) => c.id)
  businessData.chickenInventory = await prisma.chickenInventory.findMany({
    where: { businessId: { in: businessIds } }
  })

  const chickenInventoryIds = businessData.chickenInventory.map((i: any) => i.id)
  businessData.chickenBirdWeights = await prisma.chickenBirdWeight.findMany({
    where: {
      OR: [
        { cullingId: { in: chickenCullingIds } },
        { inventoryId: { in: chickenInventoryIds } }
      ]
    }
  })

  businessData.chickenInventoryMovements = await prisma.chickenInventoryMovement.findMany({
    where: { inventoryId: { in: chickenInventoryIds } }
  })

  businessData.chickenUtilityCosts = await prisma.chickenUtilityCost.findMany({
    where: { businessId: { in: businessIds } }
  })

  businessData.chickenLaborLogs = await prisma.chickenLaborLog.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 47. Stock Take Workflow
  businessData.stockTakeDrafts = await prisma.stockTakeDrafts.findMany({
    where: { businessId: { in: businessIds } }
  })
  const stockTakeDraftIds = businessData.stockTakeDrafts.map((d: any) => d.id)
  businessData.stockTakeDraftItems = await prisma.stockTakeDraftItems.findMany({
    where: { draftId: { in: stockTakeDraftIds } }
  })
  businessData.stockTakeReports = await prisma.stockTakeReports.findMany({
    where: { businessId: { in: businessIds } }
  })
  const stockTakeReportIds = businessData.stockTakeReports.map((r: any) => r.id)
  businessData.stockTakeReportEmployees = await prisma.stockTakeReportEmployees.findMany({
    where: { reportId: { in: stockTakeReportIds } }
  })

  // 48. Custom Bulk Products
  businessData.customBulkProducts = await prisma.customBulkProducts.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 49. Restaurant Prep Inventory Tracking (MBM-183)
  businessData.menuItemInventoryConfigs = await prisma.menuItemInventoryConfig.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.menuItemInventoryBatches = await prisma.menuItemInventoryBatch.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 50. Invoices & Quotations (MBM-178)
  businessData.invoices = await prisma.invoices.findMany({
    where: { businessId: { in: businessIds } }
  })
  const invoiceIds = businessData.invoices.map((i: any) => i.id)
  businessData.invoiceItems = await prisma.invoiceItems.findMany({
    where: { invoiceId: { in: invoiceIds } }
  })

  // 51. Salesperson EOD Reports (MBM-187)
  businessData.salespersonEodReports = await prisma.salespersonEodReport.findMany({
    where: { businessId: { in: businessIds } }
  })

  // MBM-396: back-entry days (a cashier's past-date paper sales, their own EOD)
  businessData.backEntryDays = await prisma.backEntryDays.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 52. Restaurant Delivery Service (MBM-184)
  businessData.deliveryCustomerAccounts = await prisma.deliveryCustomerAccounts.findMany({
    where: { businessId: { in: businessIds } }
  })
  const deliveryAccountIds = businessData.deliveryCustomerAccounts.map((a: any) => a.id)
  businessData.deliveryAccountTransactions = await prisma.deliveryAccountTransactions.findMany({
    where: { accountId: { in: deliveryAccountIds } }
  })
  businessData.deliveryRuns = await prisma.deliveryRuns.findMany({
    where: { businessId: { in: businessIds } }
  })
  // DeliveryOrderMeta has no businessId — filter via business orders
  const _deliveryOrderIds = await prisma.businessOrders.findMany({
    where: { businessId: { in: businessIds } },
    select: { id: true }
  })
  const _deliveryOrderIdList = _deliveryOrderIds.map((o: any) => o.id)
  businessData.deliveryOrderMeta = await prisma.deliveryOrderMeta.findMany({
    where: { orderId: { in: _deliveryOrderIdList } }
  })
  businessData.deliveryStatusHistory = await prisma.deliveryStatusHistory.findMany({
    where: { orderId: { in: _deliveryOrderIdList } }
  })

  // 58. Restaurant Credit Payments (MBM-206 / 20260506)
  // One record per business order where customer credit was used (unique on orderId)
  businessData.restaurantCreditPayments = await prisma.restaurantCreditPayments.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 53. Business Asset Management (MBM-185)
  // Include system-wide categories (businessId: null) + business-specific ones
  businessData.assetCategories = await prisma.assetCategory.findMany({
    where: { OR: [{ businessId: { in: businessIds } }, { businessId: null }] }
  })
  businessData.businessAssets = await prisma.businessAsset.findMany({
    where: { businessId: { in: businessIds } }
  })
  const assetIds = businessData.businessAssets.map((a: any) => a.id)
  businessData.assetDepreciationEntries = await prisma.assetDepreciationEntry.findMany({
    where: { assetId: { in: assetIds } }
  })
  businessData.assetMaintenanceLogs = await prisma.assetMaintenanceLog.findMany({
    where: { assetId: { in: assetIds } }
  })
  businessData.assetImages = await prisma.assetImage.findMany({
    where: { assetId: { in: assetIds } }
  })

  // 54. Inventory Expiry Tracking (MBM-186)
  businessData.itemExpiryBatches = await prisma.itemExpiryBatch.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.expiryActions = await prisma.expiryAction.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 56. Payment Cancellation & Manager Override (MBM-192)
  // ManagerOverrideCodes and ManagerOverrideCodeHistory are user-scoped (userId FK to users)
  businessData.managerOverrideCodes = await prisma.managerOverrideCodes.findMany({
    where: { userId: { in: userIds } }
  })

  businessData.managerOverrideCodeHistory = await prisma.managerOverrideCodeHistory.findMany({
    where: { userId: { in: userIds } }
  })

  // ManagerOverrideLogs are business-scoped (also have FK to users) —
  // businessId is nullable though (MBM-304 follow-up audit), same OR-null fix.
  businessData.managerOverrideLogs = await prisma.managerOverrideLog.findMany({
    where: { OR: [{ businessId: { in: businessIds } }, { businessId: null }] }
  })

  // OrderCancellations depend on managerOverrideLogs + businessOrders
  businessData.orderCancellations = await prisma.orderCancellation.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 55. Policy Management (MBM-189)
  // policyTemplates are global (no businessId) — back up all
  businessData.policyTemplates = await prisma.policyTemplate.findMany()
  businessData.policies = await prisma.policy.findMany({
    where: { businessId: { in: businessIds } }
  })
  const policyIds = businessData.policies.map((p: any) => p.id)
  businessData.policyVersions = await prisma.policyVersion.findMany({
    where: { policyId: { in: policyIds } }
  })
  businessData.policyAssignments = await prisma.policyAssignment.findMany({
    where: { businessId: { in: businessIds } }
  })
  const policyAssignmentIds = businessData.policyAssignments.map((a: any) => a.id)
  businessData.policyAcknowledgments = await prisma.policyAcknowledgment.findMany({
    where: { policyAssignmentId: { in: policyAssignmentIds } }
  })

  // 57. Expense Account User Access & Combo Payment Requests (MBM-197)
  businessData.expenseAccountUserAccess = await prisma.expenseAccountUserAccess.findMany()

  businessData.comboPaymentRequests = await prisma.comboPaymentRequests.findMany()

  const comboRequestIds = businessData.comboPaymentRequests.map((r: any) => r.id)
  businessData.comboPaymentRequestSections = comboRequestIds.length > 0
    ? await prisma.comboPaymentRequestSections.findMany({ where: { requestId: { in: comboRequestIds } } })
    : []
  businessData.comboPaymentRequestItems = comboRequestIds.length > 0
    ? await prisma.comboPaymentRequestItems.findMany({ where: { requestId: { in: comboRequestIds } } })
    : []
  // MBM-333: every return-for-changes on those requests
  businessData.comboPaymentRequestReturns = comboRequestIds.length > 0
    ? await prisma.comboPaymentRequestReturns.findMany({ where: { requestId: { in: comboRequestIds } } })
    : []

  // 57b. Restaurant deferred expenses (MBM-319) — recorded at purchase,
  // paid later via combo requests (lines link to comboPaymentRequestItems).
  businessData.restaurantExpenseItems = await prisma.restaurantExpenseItems.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.restaurantExpenseTransactions = await prisma.restaurantExpenseTransactions.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.restaurantExpenseLines = await prisma.restaurantExpenseLines.findMany({
    where: { transaction: { businessId: { in: businessIds } } }
  })

  // Warehouse batches and items (global — no businessId scoping)
  businessData.warehouseBatches = await (prisma as any).warehouseBatches.findMany()
  const warehouseBatchIds = businessData.warehouseBatches.map((b: any) => b.id)
  businessData.warehouseItems = warehouseBatchIds.length > 0
    ? await (prisma as any).warehouseItems.findMany({ where: { batchId: { in: warehouseBatchIds } } })
    : []
  businessData.warehouseReferenceLocks = await (prisma.$queryRaw`SELECT * FROM warehouse_reference_locks` as Promise<any[]>)
  businessData.warehouseOrderRefs = await (prisma.$queryRaw`SELECT * FROM warehouse_order_refs` as Promise<any[]>)
  const scaleBusinessFilter = businessId ? { businessId: { in: businessIds } } : {}
  businessData.weightPricingRules = await (prisma as any).weightPricingRules.findMany({
    where: scaleBusinessFilter
  })
  businessData.livestockPurchaseSessions = await (prisma as any).livestockPurchaseSessions.findMany({
    where: scaleBusinessFilter
  })
  const sessionIds: string[] = (businessData.livestockPurchaseSessions as any[]).map((s: any) => s.id)
  businessData.livestockPurchaseLines = sessionIds.length > 0
    ? await (prisma as any).livestockPurchaseLines.findMany({ where: { sessionId: { in: sessionIds } } })
    : []
  businessData.livestockVendorProfiles = await (prisma as any).livestockVendorProfiles.findMany({
    where: scaleBusinessFilter
  })

  // 60. Smart Customer Display configs
  businessData.displayProductConfigs = await (prisma as any).displayProductConfig.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.displayGlobalSettings = await (prisma as any).displayGlobalSettings.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 59. As-You-Like-It (AYLI) Combos (restaurant)
  businessData.asYouLikeItCombos = await (prisma as any).asYouLikeItCombos.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.asYouLikeItPoolItems = await (prisma as any).asYouLikeItPoolItems.findMany({
    where: { businessId: { in: businessIds } }
  })
  const aylicComboIds = (businessData.asYouLikeItCombos as any[]).map((c: any) => c.id)
  businessData.asYouLikeItComboSizes = aylicComboIds.length > 0
    ? await (prisma as any).asYouLikeItComboSizes.findMany({ where: { comboId: { in: aylicComboIds } } })
    : []
  businessData.asYouLikeItComboItems = aylicComboIds.length > 0
    ? await (prisma as any).asYouLikeItComboItems.findMany({ where: { comboId: { in: aylicComboIds } } })
    : []
  businessData.ayliPricingCalibrations = aylicComboIds.length > 0
    ? await (prisma as any).ayliPricingCalibrations.findMany({ where: { comboId: { in: aylicComboIds } } })
    : []

  // 60. Daily Specials (restaurant — MBM-237)
  businessData.dailySpecial = await (prisma as any).dailySpecial.findMany({
    where: { businessId: { in: businessIds } }
  })
  const dailySpecialIds = (businessData.dailySpecial as any[]).map((s: any) => s.id)
  businessData.dailySpecialAddOn = dailySpecialIds.length > 0
    ? await (prisma as any).dailySpecialAddOn.findMany({ where: { dailySpecialId: { in: dailySpecialIds } } })
    : []
  businessData.dailySpecialSchedule = await (prisma as any).dailySpecialSchedule.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.dailySpecialDayOverride = await (prisma as any).dailySpecialDayOverride.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 61. Cash Rounding Logs (MBM-239)
  businessData.cashRoundingLogs = await (prisma as any).cashRoundingLogs.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 62. Business Target & Cash-Flow Planning (MBM-288) - NEW
  businessData.businessTargetConfigs = await prisma.businessTargetConfig.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.businessTargetCommitments = await prisma.businessTargetCommitment.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.businessTargetOverrideHistory = await prisma.businessTargetOverrideHistory.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.businessTargetDayAdjustments = await prisma.businessTargetDayAdjustment.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.businessTradingSchedules = await prisma.businessTradingSchedule.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 63. EOD Allocation Skips - NEW
  businessData.eodAllocationSkips = await prisma.eodAllocationSkips.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 64. Product Promotions (MBM-289) - NEW
  businessData.productPromotions = await prisma.productPromotions.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 64a. Acknowledged inventory alerts (MBM-371)
  businessData.inventoryAlertAcknowledgements = await prisma.inventoryAlertAcknowledgements.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 64b. Pricing exceptions & price history (MBM-296) — added MBM-327
  businessData.productPriceHistory = await prisma.productPriceHistory.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.productExceptionReviews = await prisma.productExceptionReviews.findMany({
    where: { businessId: { in: businessIds } }
  })
  businessData.pricingExceptionSettings = await prisma.pricingExceptionSettings.findMany({
    where: { businessId: { in: businessIds } }
  })

  // 65. Category Reference Images, Tags & Image Tags (MBM-294) - NEW
  // categoryReferenceImages is shared/global reference data (scoped by
  // businessType, not businessId — mirrors inventoryDomains/inventorySubcategories
  // above), so it's collected unconditionally like they are.
  businessData.categoryReferenceImages = await prisma.categoryReferenceImages.findMany()
  // Tags.businessId is nullable (MBM-295) — null rows are the shared system
  // vocabulary (e.g. the ~317 seeded clothing tags), not owned by any one
  // business, so they must be included unconditionally alongside each
  // business's own custom tags — same OR pattern businessCategories already
  // uses for its own global/business-owned split.
  businessData.tags = await prisma.tags.findMany({
    where: { OR: [{ businessId: { in: businessIds } }, { businessId: null }] }
  })
  // An ImageTags row is relevant if either the tag itself is business-owned
  // (existing case) or the tagged image belongs to one of these businesses
  // (new case, now that a shared system tag can be attached to any
  // business's own image). Both Tags.businessId and Images.businessId are
  // nullable (shared system tags / unowned images) — each branch needs its
  // own OR-null, same as Tags' and businessCategories' own top-level
  // queries already do (MBM-304 follow-up audit).
  businessData.imageTags = await prisma.imageTags.findMany({
    where: { OR: [
      { tags: { OR: [{ businessId: { in: businessIds } }, { businessId: null }] } },
      { images: { OR: [{ businessId: { in: businessIds } }, { businessId: null }] } },
    ] }
  })
  // ProductTags (MBM-295) — links BusinessProducts to Tags; scoped via the
  // product's own businessId, same convention every other product-child
  // table in this file already uses.
  businessData.productTags = await prisma.productTags.findMany({
    where: { business_products: { businessId: { in: businessIds } } }
  })

  // 66. Attribute Options (sizes/colors preset picker) - NEW. Same nullable
  // businessId/businessType split as Tags above: businessId null +
  // businessType set are the shared clothing size/color presets seeded by
  // the migration, not owned by any one business, so they're included
  // unconditionally alongside each business's own custom values.
  businessData.attributeOptions = await prisma.attributeOptions.findMany({
    where: { OR: [{ businessId: { in: businessIds } }, { businessId: null }] }
  })

  // Extend image backup: warehouse images + product_images + inventory display images + ad images
  const warehouseImageIds = businessData.warehouseItems
    .map((i: any) => i.imageId)
    .filter((id: any) => typeof id === 'string' && id.length > 0)
  const productImageRefs = businessData.productImages
    ? (businessData.productImages as any[])
        .map((pi: any) => pi.imageId)
        .filter((id: any) => typeof id === 'string' && id.length > 0)
    : []
  // BarcodeInventoryItems display images (imageId added in MBM-233)
  const inventoryDisplayImageIds = (businessData.barcodeInventoryItems as any[] || [])
    .map((i: any) => i.imageId)
    .filter((id: any) => typeof id === 'string' && id.length > 0)
  // Advertising images stored in DisplayProductConfig (advertisingImageId added in MBM-233)
  const displayAdImageIds = (businessData.displayProductConfigs as any[] || [])
    .map((c: any) => c.advertisingImageId)
    .filter((id: any) => typeof id === 'string' && id.length > 0)
  // Expense payment receipt attachments (imageId added in MBM-271) — the one
  // relation on the Images model that wasn't already covered by this block
  // (MBM-294 audit).
  const receiptImageIds = (businessData.expensePaymentReceipts as any[] || [])
    .map((r: any) => r.imageId)
    .filter((id: any) => typeof id === 'string' && id.length > 0)
  // Category reference gallery images (MBM-294) — these can exist before any
  // product ever uses them, so they must be captured here too, not just via
  // productImageRefs above.
  const categoryReferenceImageIds = (businessData.categoryReferenceImages as any[] || [])
    .map((c: any) => c.imageId)
    .filter((id: any) => typeof id === 'string' && id.length > 0)
  const extendedImageIds = [...new Set([
    ...(businessData.images || []).map((i: any) => i.id),
    ...warehouseImageIds,
    ...productImageRefs,
    ...inventoryDisplayImageIds,
    ...displayAdImageIds,
    ...receiptImageIds,
    ...categoryReferenceImageIds,
  ])]
  if (skipImageBuffers) {
    // Deferred to writeCleanBackupStream's paginated fetch-and-stream pass.
    ;(businessData as any).__imageIdsNeeded = extendedImageIds
    ;(businessData as any).__imageSinceDate = sinceDate ? sinceDate.toISOString() : undefined
  } else if (extendedImageIds.length > (businessData.images || []).length) {
    const alreadyFetched = new Set((businessData.images || []).map((i: any) => i.id))
    const missing = extendedImageIds.filter((id: string) => !alreadyFetched.has(id))
    if (missing.length > 0) {
      const extra = (await (prisma as any).images.findMany({
        where: { id: { in: missing }, ...(sinceDate ? { createdAt: { gt: sinceDate } } : {}) }
      }))
        .map((img: any) => ({ ...img, data: Buffer.from(img.data) }))
      businessData.images = [...(businessData.images || []), ...extra]
    }
  }

  // Collect device-specific data (Category B) - only if full-device backup
  let deviceData: any = undefined

  if (includeDeviceData) {
    deviceData = {
      deviceRegistry: await prisma.deviceRegistry.findMany(),
      deviceConnectionHistory: await prisma.deviceConnectionHistory.findMany(),
    }
  }

  // Calculate statistics
  const businessRecords = countRecords(businessData)
  const deviceRecords = deviceData ? countRecords(deviceData) : 0
  const totalRecords = businessRecords + deviceRecords

  // Generate checksums
  const businessDataChecksum = generateChecksum(businessData)
  const deviceDataChecksum = deviceData ? generateChecksum(deviceData) : undefined

  // Calculate uncompressed size (estimate — see estimateJsonByteSize's own
  // comment for why this can no longer be a single JSON.stringify call)
  const uncompressedSize = estimateJsonByteSize(businessData) + (deviceData ? estimateJsonByteSize(deviceData) : 0)

  // Create metadata
  const metadata: BackupMetadata = {
    version: '3.0',
    sourceNodeId: currentNodeId,
    sourceDeviceName: os.hostname(),
    sourceHostname: os.hostname(),
    sourcePlatform: os.platform(),
    ...(options.organization ? { organization: options.organization } : {}),
    timestamp,
    createdBy,
    backupType,
    businessFilter: {
      businessId,
      includeDemoData
    },
    backedUpBusinessIds: businessIds,
    ...(since ? { incremental: { since, baseBackupTimestamp, baseSourceNodeId } } : {}),
    stats: {
      totalRecords,
      totalTables: countTables(businessData) + (deviceData ? countTables(deviceData) : 0),
      businessRecords,
      deviceRecords,
      uncompressedSize
    },
    // 6.42.0 (2026-09-09): added attributeOptions (sizes/colors preset
    // picker, migration 20260907080000) — landed without backup coverage.
    // 6.44.0 (2026-10-08): MBM-305 vehicle licensing status/retirement —
    // added vehicleStatusHistory (scoped via parent vehicle) and
    // vehicleRetirementReasons (global lookup table, like issuingAuthorities).
    // 6.45.0 (2026-10-09): MBM-306 resolved-alert tracking — vehicleLicenses
    // gained a self-referential supersedesLicenseId column (a renewal links
    // back to the exact license it replaces); added to SELF_REFERENTIAL_TABLES
    // in restore-clean.ts for two-pass restore, same as vehicleServiceJobs
    // .reworkOfJobId — no new table, but a real restore-ordering fix.
    // 6.46.0 (2026-10-11): MBM-307 chat attachments — added chatAttachments
    // (PDF/JPEG/PNG bytea, like `images`; messageId FK nullable for an
    // upload not yet attached to a sent message).
    // 6.48.0 (2026-10-21): MBM-327 audit — added the MBM-296 pricing tables
    // productPriceHistory, productExceptionReviews, pricingExceptionSettings.
    // 6.49.0 (2026-10-24): MBM-328 chatMessageReactions.
    // 6.50.0 (2026-10-30): MBM-329 sampleOffers, sampleOfferPromoItems,
    // sampleOfferSubstitutions.
    // 6.51.0 (2026-10-31): MBM-331 farmControlCameraBusinesses,
    // farmControlUserLinks, farmCameraUserPreferences (farmControlIntegrations
    // is server-specific and not backed up).
    // 6.52.0 (2026-11-15): MBM-333 comboPaymentRequestReturns.
    // 6.53.0 (2026-11-28): MBM-360 userPageVisits.
    // 6.54.0 (2026-11-29): MBM-371 inventoryAlertAcknowledgements.
    // 6.56.0 (2026-12-09): MBM-396 backEntryDays.
    schemaVersion: '6.58.0', // MBM-405: customerItemRequests, customerItemRequestDemands, customerItemRequestHistory (6.57.0 MBM-403: internalLoans, internalLoanRepayments)
    checksums: {
      businessData: businessDataChecksum,
      deviceData: deviceDataChecksum
    },
    // Legacy fields
    includeAuditLogs,
    includeBusinessData,
    note: businessId
      ? `Business-specific backup (${businessId})`
      : includeDemoData
        ? 'Demo data included'
        : 'Production data (demo excluded)'
  }

  return {
    metadata,
    businessData,
    deviceData
  }
}

export interface BackupStreamProgress {
  table: string
  processed: number
  total: number
}

/**
 * Streaming counterpart to createCleanBackup - writes tables directly to a
 * gzip file on disk in RESTORE_ORDER (dependency order), instead of
 * assembling one giant in-memory object and JSON.stringify-ing it (up to
 * three times, previously - once for checksum, once for size, once for
 * compression). Images (the actual size/memory driver added by MBM-294's
 * shared image pool) are fetched and written in paginated batches, never
 * all held in memory at once.
 *
 * Produces `metadata.formatVersion = 2` so the restore side can tell this
 * file's tables are safely streamable in file order, vs. an older backup
 * (formatVersion absent) whose key order isn't guaranteed and must go
 * through the original restoreCleanBackup() in-memory path instead.
 */
export async function writeCleanBackupStream(
  prisma: PrismaClient,
  options: Parameters<typeof createCleanBackup>[1],
  outputPath: string,
  onProgress?: (p: BackupStreamProgress) => void
): Promise<{ filePath: string; sizeBytes: number; checksum: string; totalRecords: number }> {
  const { businessData, deviceData, metadata } = await createCleanBackup(prisma, {
    ...options,
    skipImageBuffers: true
  })

  const imageIdsNeeded: string[] = (businessData as any).__imageIdsNeeded || []
  const imageSinceDate: string | undefined = (businessData as any).__imageSinceDate
  delete (businessData as any).__imageIdsNeeded
  delete (businessData as any).__imageSinceDate
  delete (businessData as any).images // written specially below, in its RESTORE_ORDER position

  const hash = crypto.createHash('sha256')
  let totalRecords = 0

  const gzip = createGzip()
  const fileStream = fs.createWriteStream(outputPath)
  gzip.pipe(fileStream)

  // MBM-334: onProgress throws when the user stops the backup — close the
  // file first so the caller can delete the partial file (Windows locks it).
  const report = (p: BackupStreamProgress) => {
    try {
      onProgress?.(p)
    } catch (e) {
      gzip.destroy()
      fileStream.destroy()
      throw e
    }
  }

  const write = (text: string) => {
    hash.update(text)
    gzip.write(text)
  }

  write('{"businessData":{')

  const tableNames = RESTORE_ORDER.filter(name => name !== 'images')
  let firstKey = true
  for (const tableName of tableNames) {
    const rows = (businessData as any)[tableName]
    if (rows === undefined) continue
    if (!firstKey) write(',')
    firstKey = false
    write(JSON.stringify(tableName) + ':' + JSON.stringify(rows))
    const count = Array.isArray(rows) ? rows.length : 0
    totalRecords += count
    report({ table: tableName, processed: count, total: count })
  }

  // Images - fetched and written in paginated batches, never all in memory
  // at once. This is the table MBM-294 made expensive.
  if (!firstKey) write(',')
  write('"images":[')
  const BATCH_SIZE = 200
  let imagesWritten = 0
  for (let i = 0; i < imageIdsNeeded.length; i += BATCH_SIZE) {
    const batchIds = imageIdsNeeded.slice(i, i + BATCH_SIZE)
    const batch = await prisma.images.findMany({
      where: {
        id: { in: batchIds },
        ...(imageSinceDate ? { createdAt: { gt: new Date(imageSinceDate) } } : {})
      }
    })
    for (const img of batch as any[]) {
      if (imagesWritten > 0) write(',')
      // base64, not the default {type:"Buffer",data:[...]} shape - roughly
      // a third of the size for the same binary data as decimal-byte-array JSON.
      write(JSON.stringify({
        ...img,
        data: Buffer.from(img.data).toString('base64'),
        __encoding: 'base64'
      }))
      imagesWritten++
    }
    totalRecords += batch.length
    report({ table: 'images', processed: imagesWritten, total: imageIdsNeeded.length })
  }
  write(']}') // close images array, close businessData object

  if (deviceData) {
    write(',"deviceData":' + JSON.stringify(deviceData))
  }

  // MBM-384 5b: the organization's saved files (documents, display ads,
  // payroll exports) — full backups only, since a single business's backup
  // can't tell which files are its own. Restore and validation read only
  // businessData / deviceData, so older code ignores this section.
  let filesWritten = 0, fileBytes = 0
  if (!options?.businessId && (options?.backupType ?? 'full') !== 'business-specific') {
    write(',"orgFiles":[')
    for (const file of listOrganizationFiles()) {
      let data: Buffer
      try { data = await fs.promises.readFile(file.abs) } catch { continue } // removed meanwhile
      if (filesWritten > 0) write(',')
      write(JSON.stringify({ path: file.rel, size: data.length, data: data.toString('base64') }))
      filesWritten++; fileBytes += data.length
      if (gzip.writableNeedDrain) await new Promise(r => gzip.once('drain', r))
    }
    write(']')
  }

  // metadata last - its checksum covers everything written above, without a
  // second full-file read/stringify pass just to compute one.
  const dataChecksum = hash.digest('hex')
  const finalMetadata = {
    ...metadata,
    stats: {
      ...metadata.stats,
      totalRecords,
      totalTables: metadata.stats.totalTables + (imagesWritten > 0 ? 1 : 0)
    },
    checksums: { ...metadata.checksums, streamedData: dataChecksum },
    formatVersion: 2,
    orgFiles: { count: filesWritten, bytes: fileBytes }, // MBM-384 5b
    // MBM-388: restorable only into this organization (see backup-seal.ts)
    // MBM-393: sealed with the organization's own key (restores on any server running it)
    ...(options?.organization && options.sealKey ? { seal: makeBackupSeal(options.organization.slug, dataChecksum, options.sealKey) } : {}),
  }
  // Written directly to the gzip stream (not via write()) since the hash
  // is already finalized above and metadata is deliberately excluded from it.
  const metadataText = ',"metadata":' + JSON.stringify(finalMetadata) + '}'
  gzip.write(metadataText)

  gzip.end()
  await new Promise<void>((resolve, reject) => {
    fileStream.on('finish', () => resolve())
    fileStream.on('error', reject)
    gzip.on('error', reject)
  })

  const sizeBytes = fs.statSync(outputPath).size
  return { filePath: outputPath, sizeBytes, checksum: dataChecksum, totalRecords }
}
