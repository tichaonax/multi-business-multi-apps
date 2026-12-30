/**
 * Clean Restore Implementation
 * Restores backup data deterministically using upsert operations
 * Ensures same backup can be restored multiple times with identical results
 *
 * Features:
 * - Smart device detection: Skips device-specific data when restoring to different device
 * - Business data always restores with preserved IDs for cross-device sync
 * - Device data only restores to same device
 */

import { PrismaClient } from '@prisma/client'
import crypto from 'crypto'
import os from 'os'

// Disable verbose logging in production for performance
const VERBOSE_LOGGING = process.env.VERBOSE_RESTORE_LOGGING === 'true'

type AnyPrismaClient = PrismaClient & any

/**
 * Deterministic per-machine identifier used for same-device-restore
 * detection (see `isSameDevice` below) — gates whether device-specific data
 * (deviceRegistry/deviceConnectionHistory) restores. Previously looked up a
 * `SyncNodes` row (removed along with the rest of the legacy peer-sync
 * system — see ai-contexts/project-plans/review/projectplan-NOTKT-remove-legacy-sync-service-2026-09-12.md);
 * hostname+platform alone is simpler and, unlike the old fallback path, is
 * actually stable across calls on the same machine (no random suffix).
 */
function getCurrentNodeId(): string {
  return `node-${os.platform()}-${os.hostname()}`
}

/**
 * Restore order - dependencies first, then dependent tables
 * This ensures foreign key constraints are satisfied
 */
export const RESTORE_ORDER = [
  // System settings (no dependencies)
  'systemSettings',

  // Reference data (no dependencies)
  'emojiLookup',
  'jobTitles',
  'compensationTypes',
  'benefitTypes',
  'idFormatTemplates',
  'driverLicenseTemplates',
  'projectTypes',

  // Payroll tax reference data (global, no FK dependencies)
  'payeTaxBrackets',        // PAYE tax brackets by year
  'payrollTaxConstants',    // NSSA + AIDS Levy rates by year

  // Inventory and expense reference data
  'expenseDomains',
  'expenseCategories',
  'expenseSubcategories',
  'expenseSubSubcategories',      // Depends on expenseSubcategories

  // Supplier / contractor / payee category reference data
  'supplierCategoryGroups',
  'supplierCategories',           // Depends on supplierCategoryGroups
  'contractorCategoryGroups',
  'contractorCategories',         // Depends on contractorCategoryGroups
  'payeeCategoryGroups',
  'payeeCategories',              // Depends on payeeCategoryGroups

  // Users and authentication
  'users',
  'accounts',
  'permissions',  // Security permissions (no FK dependencies)
  'userPermissions',  // Depends on users and permissions
  'permissionTemplates',  // Depends on users via createdBy FK
  'seedDataTemplates',  // Depends on users via createdBy FK
  'paymentNotes',       // Depends on users (userId FK, optional)

  // Businesses (core entity)
  'businesses',
  'businessMemberships',
  'businessAccounts',
  'businessLocations',
  'businessBrands',

  // Images (binary photos) — moved ahead of inventoryDomains/businessCategories/
  // employees: MBM-294 added an optional inventoryDomains.iconImageId -> images
  // FK, so images must exist before domains/categories do, in addition to the
  // pre-existing "must come before employees which reference them" requirement.
  'images',

  // Inventory domains (top-level taxonomy tier) — depends on images (iconImageId, MBM-294)
  'inventoryDomains',

  // Business categories and suppliers (shared data)
  'businessCategories',
  'businessSuppliers',
  'supplierRatings',          // Depends on businesses, businessSuppliers, users
  'inventorySubcategories',

  // MBM-294: category reference image gallery + per-business tags — depend
  // on businesses/images/businessCategories/inventorySubcategories above.
  'categoryReferenceImages',
  'tags',
  'imageTags',
  // Attribute Options (sizes/colors preset picker) — only depends on
  // businesses/users, same shared/business-owned split as tags above.
  'attributeOptions',

  // Persons (for various associations)
  'persons',

  // Employees and HR (two-pass: first without supervisorId, then update)
  'employees',
  'employeeContracts',
  'employeeBusinessAssignments',
  'employeeBenefits',
  'employeeAllowances',
  'employeeBonuses',
  'employeeDeductions',
  'employeeLoans',
  'employeeSalaryIncreases',
  'leavePolicies',              // depends on businesses only (umbrella + optional business FK)
  'employeeLeaveRequests',
  'employeeLeaveBalance',
  'employeeAttendance',
  'employeeTimeTracking',
  'employeeLoginLog',           // depends on employees
  'externalClockIn',            // depends on businesses
  'disciplinaryActions',
  'employeeDeductionPayments',
  'employeeLoanPayments',
  'contractBenefits',
  'contractRenewals',
  'employeeAbsences',           // depends on businesses + employees
  'perDiemEntries',             // depends on businesses + employees + users

  // Weight pricing rules must come before businessProducts (FK: business_products.weightPricingRuleId)
  'weightPricingRules',       // Depends on businesses only — moved here for MBM-229 FK

  // Products and inventory
  'businessProducts',
  'productVariants',
  'productBarcodes',
  'productImages',
  'productAttributes',
  'productTags',              // MBM-295 — needs businessProducts + tags (tags is restored earlier, above)
  'businessStockMovements',
  'productPriceChanges',      // Product price audit trail
  'clothingBaleCategories',   // No FK dependencies (reference table)
  'clothingBales',            // Depends on businesses, clothingBaleCategories, employees
  'clothingBaleBogoHistory',       // Depends on clothingBales, users
  'clothingLabelPrintHistory',     // Depends on clothingBales (nullable), businesses, users

  // Customers and orders
  'businessCustomers',
  'businessOrders',
  'businessOrderItems',
  'businessTransactions',
  'customerLaybys',
  'customerLaybyPayments',
  'customerItemRequests',       // MBM-405: depends on businesses + businessProducts
  'customerItemRequestDemands', // MBM-405: depends on customerItemRequests + businessCustomers
  'customerItemRequestHistory', // MBM-405: depends on customerItemRequests

  // Restaurant Credit Payments (MBM-206 / 20260506 — unique on orderId)
  'restaurantCreditPayments', // Depends on businesses, businessOrders, businessCustomers

  // Promo Campaigns, Coupons and Customer Rewards
  'promoCampaigns',           // Depends on businesses
  'customerRewards',          // Depends on businesses, businessCustomers, promoCampaigns, businessOrders
  // Free menu samples (MBM-329)
  'sampleOffers',             // Depends on businesses, businessCustomers, businessProducts, businessOrders (@unique offerCode)
  'sampleOfferPromoItems',    // Depends on sampleOffers
  'sampleOfferSubstitutions', // Depends on sampleOffers, businessOrders
  'farmControlCameraBusinesses', // MBM-331: depends on businesses (@@unique cameraId+businessId)
  'coupons',                  // Depends on businesses, employees
  'couponUsages',             // Depends on coupons, businessOrders, employees

  // Meal Program (participants and config before transactions)
  'mealProgramParticipants',  // Depends on businesses, employees, persons, users
  'mealProgramEligibleItems', // Depends on businesses, businessProducts, users

  // Saved reports and display ads
  'savedReports',             // Depends on businesses, users
  'customerDisplayAds',       // Depends on businesses
  'posTerminalConfigs',       // Depends on businesses

  // Expense accounts (order matters: grants/lenders/loans before deposits; ledger before payments)
  'expenseAccounts',
  'expenseAccountGrants',       // depends on expenseAccounts + users
  'expenseAccountAutoDeposits', // depends on expenseAccounts + businesses
  'businessRentConfigs',        // depends on expenseAccounts + businesses + businessSuppliers
  'personalDepositSources',     // no FK dependencies (reference table)
  'expenseAccountLenders',      // no FK dependencies (reference table)
  'expenseAccountLoans',        // depends on expenseAccounts + expenseAccountLenders
  'fundSources',                // MUST come before expenseAccountDeposits (deposits FK → fundSources)
  'expenseAccountDeposits',     // depends on expenseAccounts + personalDepositSources + expenseAccountLoans + fundSources
  'businessTransferLedger',     // depends on expenseAccounts
  'groupedEODRuns',             // depends on businesses (no expense account FK)
  'groupedEODRunDates',         // depends on groupedEODRuns
  'eodPaymentBatches',          // depends on businesses — MUST come before paymentBatchSubmissions
  'paymentBatchSubmissions',    // depends on eodPaymentBatches + expenseAccounts + expenseAccountDeposits
  'expenseAccountPayments',     // depends on expenseAccounts + businessTransferLedger + paymentBatchSubmissions + eodPaymentBatches
  'expensePaymentVouchers',     // depends on expenseAccountPayments + businesses + employees
  'expensePaymentReceipts',     // depends on expenseAccountPayments
  'expensePaymentReceiptReviews', // depends on expenseAccountPayments + users
  'expenseAccountUserAccess',   // depends on expenseAccounts + users (MBM-197)
  'comboPaymentRequests',       // depends on expenseAccounts + users + expenseAccountPayments (MBM-197)
  'comboPaymentRequestSections', // depends on comboPaymentRequests + persons + users + employees + businesses + businessSuppliers
  'comboPaymentRequestItems',   // depends on comboPaymentRequests + comboPaymentRequestSections + expenseCategories + expenseSubcategories
  'comboPaymentRequestReturns', // MBM-333: depends on comboPaymentRequests + users
  'restaurantExpenseItems',     // MBM-319: depends on businesses + expenseCategories + expenseSubcategories + users (@@unique businessId+nameKey)
  'restaurantExpenseTransactions', // MBM-319: depends on businesses + expenseAccounts + users (@unique reference)
  'restaurantExpenseLines',     // MBM-319: depends on restaurantExpenseTransactions + restaurantExpenseItems + comboPaymentRequestItems
  'supplierPaymentRequests',    // Depends on businesses, businessSuppliers, expenseAccounts, users
  'supplierPaymentRequestItems', // Depends on supplierPaymentRequests, expenseCategories, expenseSubcategories
  'supplierPaymentRequestPartials', // Depends on supplierPaymentRequests, expenseAccountPayments, users
  'cashAllocationReports',      // depends on businesses + groupedEODRuns
  'cashAllocationLineItems',    // depends on cashAllocationReports + expenseAccountDeposits
  'cashBucketEntries',          // depends on businesses + users
  'internalLoans',              // MBM-403: depends on businesses + expenseAccounts
  'internalLoanRepayments',     // MBM-403: depends on internalLoans
  'pettyCashRequests',          // depends on businesses + expenseAccounts + expenseAccountDeposits + expenseAccountPayments
  'pettyCashTransactions',      // depends on pettyCashRequests + expenseAccountPayments
  'paymentReversalLogs',        // depends on businesses + users + pettyCashRequests
  'ecocashConversions',         // depends on businesses + users

  // Payroll
  'payrollAccounts',
  'payrollAccountDeposits',     // Depends on payrollAccounts
  'payrollAccountPayments',     // Depends on payrollAccounts
  'payrollPaymentVouchers',     // Depends on payrollAccountPayments
  'accountOutgoingLoans',       // Depends on expenseAccounts + payrollAccounts
  'accountOutgoingLoanPayments', // Depends on accountOutgoingLoans
  'businessLoans',              // Depends on expenseAccounts + users (no businessId FK)
  'businessLoanManagers',       // Depends on businessLoans + users
  'businessLoanExpenses',       // Depends on businessLoans + users
  'businessLoanPreLockRepayments', // Depends on businessLoans + users
  'loanWithdrawalRequests',     // Depends on businessLoans + expenseAccountPayments
  'payrollPeriods',
  'payrollEntries',
  'payrollEntryBenefits',
  'payrollExports',
  'payrollAdjustments',
  'payrollSlips',               // Depends on payrollPeriods + payrollEntries
  'payrollZimraRemittances',    // Depends on payrollPeriods
  'mealProgramTransactions',    // Depends on mealProgramParticipants, businessOrders, expenseAccounts, employees, users

  // Personal finance
  'personalBudgets',
  'personalExpenses',

  // Projects
  'projects',
  'projectStages',
  'projectContractors',
  'projectTransactions',
  'constructionProjects',
  'constructionExpenses',
  'stageContractorAssignments',

  // Vehicles
  'vehicles',
  'vehicleDrivers',
  'vehicleExpenses',
  'vehicleRenewalReceipts',  // Must come before vehicleLicenses (renewalReceiptId FK)
  'vehicleLicenses',
  'driverAuthorizations',  // MUST come before vehicleTrips (composite FK dependency)
  'vehicleMaintenanceRecords',
  'vehicleMaintenanceServices',
  'vehicleMaintenanceServiceExpenses',
  'vehicleTrips',  // Depends on driverAuthorizations via composite FK
  'vehicleReimbursements',
  'vehicleExemptions',     // depends on vehicles only
  'vehicleStatusHistory',  // MBM-305: depends on vehicles + users (changedByUserId)
  'issuingAuthorities',    // global lookup table, no FK dependencies
  'vehicleRetirementReasons', // MBM-305: global lookup table, no FK dependencies

  // Vehicle Service business type (MBM-262)
  'vehicleServiceLabourRates',            // Depends on businesses + inventorySubcategories + users
  'vehicleServiceContractors',            // Depends on businesses + persons + users
  'vehicleServiceJobs',                   // Depends on businesses + businessCustomers + businessOrders + users + vehicleServiceContractors (self-ref: reworkOfJobId)
  'vehicleServiceTasks',                  // Depends on vehicleServiceJobs + inventorySubcategories + vehicleServiceContractors
  'vehicleServiceContractorSkills',       // Depends on vehicleServiceContractors
  'vehicleServiceContractorServices',     // Depends on vehicleServiceContractors + inventorySubcategories
  'vehicleServiceContractorPayouts',      // Depends on vehicleServiceContractors + businesses + expenseAccountPayments + users
  'vehicleServiceContractorPayoutItems',  // Depends on vehicleServiceContractorPayouts + vehicleServiceTasks
  'vehicleServicePartsRequests',          // Depends on vehicleServiceJobs + vehicleServiceTasks + vehicleServiceContractors + users + productVariants
  'vehicleServiceJobParts',               // Depends on vehicleServiceJobs + productVariants + vehicleServicePartsRequests
  'vehiclePartCompatibility',             // Depends on businessProducts

  // WiFi Portal - Token Configurations (ESP32 system)
  'tokenConfigurations',  // Must come before wifiTokens and businessTokenMenuItems
  'businessTokenMenuItems',  // Depends on tokenConfigurations and businesses
  'wifiTokens',  // Depends on tokenConfigurations and businesses
  'wifiTokenDevices',  // Depends on wifiTokens
  'wifiTokenSales',  // Depends on wifiTokens and businesses
  'wiFiUsageAnalytics',  // Depends on businesses

  // WiFi Portal - R710 System (must come before menuComboItems!)
  'r710DeviceRegistry',  // No FK dependencies
  'r710BusinessIntegrations',  // Depends on businesses and r710DeviceRegistry
  'r710Wlans',  // Depends on businesses and r710DeviceRegistry
  'r710TokenConfigs',  // Depends on businesses - CRITICAL: menuComboItems references this!
  'r710Tokens',  // Depends on r710TokenConfigs and businesses
  'r710TokenSales',  // Depends on r710Tokens and businesses
  'r710DeviceTokens',  // Depends on r710Tokens
  'r710BusinessTokenMenuItems',  // Depends on r710TokenConfigs and businesses
  'r710SyncLogs',  // No critical FKs
  'r710RemoteAgents',     // Depends on r710DeviceRegistry + users (MBM-272)
  'r710AgentRequestLog',  // Depends on r710RemoteAgents (MBM-272)

  // Restaurant/Menu (AFTER r710TokenConfigs!)
  'menuItems',
  'menuCombos',
  'menuComboItems',  // Depends on menuCombos AND r710TokenConfigs (tokenConfigId FK)
  'menuPromotions',

  // As-You-Like-It (AYLI) Combos — restaurant (MBM-230)
  'asYouLikeItCombos',       // Depends on businesses
  'asYouLikeItPoolItems',    // Depends on businesses
  'asYouLikeItComboSizes',   // Depends on asYouLikeItCombos
  'asYouLikeItComboItems',   // Depends on asYouLikeItCombos + asYouLikeItPoolItems
  'ayliPricingCalibrations', // Depends on asYouLikeItCombos + businesses

  // Smart Customer Display configs (MBM-232)
  'displayProductConfigs',   // Depends on businesses
  'displayGlobalSettings',   // Depends on businesses (@unique businessId)

  // Daily Specials (MBM-237)
  'dailySpecial',            // Depends on businesses + businessProducts
  'dailySpecialAddOn',       // Depends on dailySpecial + businessProducts
  'dailySpecialSchedule',    // Depends on businesses + dailySpecial
  'dailySpecialDayOverride', // Depends on businesses + dailySpecial (optional FK)
  'cashRoundingLogs',        // Depends on businesses only (orderId is optional, no FK enforced)

  // Business Target & Cash-Flow Planning (MBM-288)
  'businessTargetConfigs',         // Depends on businesses + users (createdBy/updatedBy)
  'businessTargetCommitments',     // Depends on businesses + users
  'businessTargetOverrideHistory', // Depends on businesses + users
  'businessTargetDayAdjustments',  // Depends on businesses + users (@@unique businessId+date)
  'businessTradingSchedules',      // Depends on businesses + users (@unique businessId)

  // EOD Allocation Skips
  'eodAllocationSkips',      // Depends on businesses + users (@@unique businessId+allocationType+configKey+eodDate)

  // Product Promotions (MBM-289)
  'productPromotions',       // Depends on businesses only (itemId is a polymorphic reference, no FK)
  'inventoryAlertAcknowledgements', // MBM-371: depends on businesses only (@@unique businessId+alertKey)

  // Pricing exceptions & price history (MBM-296, backed up since MBM-327)
  'productPriceHistory',       // Depends on businesses + users (productRefId is polymorphic, no FK)
  'productExceptionReviews',   // Depends on businesses + users (@@unique businessId+catalogSource+productRefId+exceptionType)
  'pricingExceptionSettings',  // Depends on businesses (@unique businessId)

  'orders',
  'orderItems',

  // Workstation Agents & Remote Printing (MBM-275/283) — MUST come before
  // networkPrinters (workstationAgentId FK) and defaultReceiptPrinterConfigs
  'workstationAgents',          // Depends on businesses + users
  'scaleDeviceConfigs',         // Depends on businesses + workstationAgents
  'workstationAgentRequestLog', // Depends on workstationAgents
  'qzPrinterConfigs',           // Depends on businesses + workstationAgents (optional) + users
  'printTerminals',             // Depends on businesses + users

  // Barcode Management System
  'networkPrinters',  // No FK dependencies (device-level)
  'defaultReceiptPrinterConfigs', // Depends on businesses + workstationAgents (optional) + printTerminals (optional) + networkPrinters + users
  'barcodeTemplates',  // Depends on businesses
  'barcodeInventoryItems',  // Depends on businesses
  'barcodePrintJobs',  // Depends on businesses
  'printJobs',  // Depends on businesses
  'reprintLog',  // Depends on businesses

  // Portal Integrations
  'portalIntegrations',  // Depends on businesses

  // SKU Sequences
  'skuSequences',  // Depends on businesses

  // MAC ACL
  'macAclEntry',  // No FK dependencies

  // Miscellaneous
  'supplierProducts',
  'inventoryTransfers',       // depends on businesses + employees
  'inventoryTransferItems',   // depends on inventoryTransfers + productVariants
  'interBusinessLoans',
  'loanTransactions',
  'receiptSequences',

  // Chat
  'chatRooms',               // Depends on users
  'chatMessages',            // Depends on chatRooms, users
  'chatParticipants',        // Depends on chatRooms, users
  'chatMessageRecipients',   // Depends on chatMessages, users (MBM-210 targeted replies)
  'chatMessageDismissals',   // Depends on chatMessages, users — per-user "delete for me" on a system alert
  'chatMessageReactions',    // MBM-328: depends on chatMessages, users (@@unique messageId+userId+emoji)
  'chatAttachments',         // Depends on chatMessages (nullable — unsent at backup time), users (MBM-307)
  'farmControlUserLinks',      // MBM-331: depends on users (@unique userId)
  'farmCameraUserPreferences', // MBM-331: depends on users (@unique userId)
  'userPageVisits', // MBM-360: depends on users (unique userId + path)
  'farmCameraAlertPauses', // MBM-340 (added MBM-383): depends on users (unique userId + cameraId)

  // Notifications
  'appNotifications',   // Depends on users

  // Chicken Run Management (MBM-145)
  'chickenRunSettings',          // Depends on businesses (@unique businessId)
  'chickenVaccinationSchedules', // Depends on businesses
  'chickenBatches',              // Depends on businesses + businessSuppliers
  'chickenMortality',            // Depends on chickenBatches
  'chickenFeedLogs',             // Depends on chickenBatches + businessSuppliers
  'chickenMedicationLogs',       // Depends on chickenBatches
  'chickenWeightLogs',           // Depends on chickenBatches
  'chickenVaccinationLogs',      // Depends on chickenBatches + chickenVaccinationSchedules
  'chickenCulling',              // Depends on chickenBatches
  'chickenInventory',            // Depends on chickenCulling + businesses + businessSuppliers
  'chickenBirdWeights',          // Depends on chickenCulling + chickenInventory
  'chickenInventoryMovements',   // Depends on chickenInventory
  'chickenUtilityCosts',         // Depends on businesses
  'chickenLaborLogs',            // Depends on businesses

  // Stock Take Workflow (depends on businesses, users, employees, businessProducts)
  'stockTakeDrafts',           // Depends on businesses, users
  'stockTakeDraftItems',       // Depends on stockTakeDrafts, businessProducts, productVariants
  'stockTakeReports',          // Depends on businesses, users, stockTakeDrafts
  'stockTakeReportEmployees',  // Depends on stockTakeReports, employees, users

  // Custom Bulk Products (depends on businesses, categories, suppliers, employees)
  'customBulkProducts',

  // Restaurant Prep Inventory Tracking (MBM-183 — depends on businesses, businessProducts, users)
  'menuItemInventoryConfigs',   // @@unique([businessProductId, businessId])
  'menuItemInventoryBatches',   // depends on menuItemInventoryConfigs (via businessProductId)

  // Invoices & Quotations (MBM-178 — depends on businesses, businessCustomers, users)
  'invoices',           // Depends on businesses, users (preparedById), businessCustomers (optional)
  'invoiceItems',       // Depends on invoices

  // Salesperson EOD Reports (MBM-187 — depends on businesses + users)
  'salespersonEodReports',  // Depends on businesses, users (salespersonId, submittedById)
  'backEntryDays',          // MBM-396: depends on businesses, users (cashierId, submittedById, approvedById)

  // Restaurant Delivery Service (MBM-184)
  'deliveryCustomerAccounts',    // Depends on businesses, businessCustomers
  'deliveryAccountTransactions', // Depends on deliveryCustomerAccounts
  'deliveryRuns',                // Depends on businesses, employees
  'deliveryOrderMeta',           // Depends on businessOrders, deliveryRuns (optional)
  'deliveryStatusHistory',       // Depends on deliveryOrderMeta (orderId FK)

  // Business Asset Management (MBM-185)
  'assetCategories',             // System-wide (businessId nullable) — no hard deps
  'businessAssets',              // Depends on businesses, assetCategories (optional)
  'assetDepreciationEntries',    // Depends on businessAssets
  'assetMaintenanceLogs',        // Depends on businessAssets
  'assetImages',                 // Depends on businessAssets

  // Inventory Expiry Tracking (MBM-186)
  'itemExpiryBatches',           // Depends on businesses, barcodeInventoryItems
  'expiryActions',               // Depends on businesses, itemExpiryBatches

  // Policy Management (MBM-189)
  'policyTemplates',             // No FK dependencies (global reference table)
  'policies',                    // Depends on businesses, users (createdById)
  'policyVersions',              // Depends on policies, users (createdById, publishedById)
  'policyAssignments',           // Depends on policies, businesses, users
  'policyAcknowledgments',       // Depends on policyAssignments, businesses, users

  // Payment Cancellation & Manager Override (MBM-192)
  'managerOverrideCodes',         // Depends on users (userId @unique FK)
  'managerOverrideCodeHistory',   // Depends on users (userId FK)
  'managerOverrideLogs',          // Depends on users (managerId, requestedBy) + businesses
  'orderCancellations',           // Depends on managerOverrideLogs + businessOrders + users + businessCustomers

  // Audit logs (optional — only present when backup was created with includeAuditLogs=true)
  'auditLogs',          // Depends on users

  // Warehouse staging (MBM-222, MBM-225)
  'warehouseBatches',       // Depends on users (importedBy)
  'warehouseItems',         // Depends on warehouseBatches, images (imageId), users (movedBy)
  'warehouseReferenceLocks', // Depends on users (lockedById)
  'warehouseOrderRefs',      // No foreign key dependencies — standalone order/tracking max table
  // Scale integration (MBM-226) — weightPricingRules moved earlier (before businessProducts) for MBM-229 FK
  'livestockPurchaseSessions', // Depends on businesses, business_suppliers
  'livestockPurchaseLines',    // Depends on livestockPurchaseSessions
  'livestockVendorProfiles',   // Depends on businesses, business_suppliers (MBM-227)
]

/**
 * Tables with self-referential or circular foreign keys that need two-pass restore
 * First pass: insert with these FK fields set to null
 * Second pass: update with actual FK values
 *
 * This handles:
 * - Self-referential FKs (e.g., employees.supervisorId → employees.id)
 * - Cross-table FKs that may reference records not yet created (e.g., employeeContracts.supervisorId → employees.id)
 */
const SELF_REFERENTIAL_TABLES: Record<string, string[]> = {
  'employees': ['supervisorId'],
  'employeeContracts': ['supervisorId'],  // References employees.id - needs deferred insert
  'vehicleServiceJobs': ['reworkOfJobId'],  // References vehicleServiceJobs.id (MBM-262)
  'images': ['thumbnailImageId'],  // References images.id — a full-size image's thumbnail is itself another Images row (MBM-297 Phase C)
  'chatMessages': ['parentId'],  // A thread reply references its own parent chatMessages row (MBM-210/301)
  'vehicleLicenses': ['supersedesLicenseId', 'includedInLicenseId'],  // A renewal references the exact license row it replaces (MBM-306); a radio/insurance licence the registration it came with (MBM-354)
  'comboPaymentRequests': ['outgoingLoanId']  // MBM-333: the loan (accountOutgoingLoans) is restored later in RESTORE_ORDER
}

/**
 * Tables with unique constraints on non-ID fields
 * Maps table name to the unique field(s) to use for upsert matching
 */
const UNIQUE_CONSTRAINT_FIELDS: Record<string, string | { fields: string[] }> = {
  // Account tables with unique accountNumber
  'payrollAccounts': 'accountNumber',
  'expenseAccounts': 'accountNumber',

  // Expense account grants (composite unique)
  'expenseAccountGrants': { fields: ['expenseAccountId', 'userId'] },

  // Type/lookup tables with unique name
  'projectTypes': 'name',
  'benefitTypes': 'name',
  'compensationTypes': 'name',
  'expenseDomains': 'name',
  'expensePaymentVouchers': 'paymentId',
  'permissions': 'name',
  'jobTitles': 'title',

  // Promo system unique constraints
  'customerRewards': 'couponCode',
  'sampleOffers': 'offerCode',

  // MBM-331 Farm Control
  'farmControlCameraBusinesses': { fields: ['cameraId', 'businessId'] },
  'farmControlUserLinks': 'userId',
  'farmCameraUserPreferences': 'userId',
  'userPageVisits': { fields: ['userId', 'path'] }, // MBM-360
  'backEntryDays': { fields: ['businessId', 'cashierId', 'businessDate'] }, // MBM-396
  'farmCameraAlertPauses': { fields: ['userId', 'cameraId'] }, // MBM-340 (added MBM-383)

  // Coupons: unique on (businessId, code) — cross-server restores can have same code, different id
  'coupons': { fields: ['businessId', 'code'] },

  // SupplierRatings: unique on (supplierId, businessId, ratedBy)
  'supplierRatings': { fields: ['supplierId', 'businessId', 'ratedBy'] },

  // Business Rent Config: unique on businessId
  'businessRentConfigs': 'businessId',

  // Expense Account Auto Deposits: unique on (businessId, expenseAccountId)
  'expenseAccountAutoDeposits': { fields: ['businessId', 'expenseAccountId'] },

  // Business Loan Managers: unique on (loanId, userId)
  'businessLoanManagers': { fields: ['loanId', 'userId'] },

  // Loan Withdrawal Requests: unique on requestNumber
  'loanWithdrawalRequests': 'requestNumber',

  // Expense Account User Access: unique on (accountId, userId)
  'expenseAccountUserAccess': { fields: ['accountId', 'userId'] },

  // Manager Override Codes: unique on userId (one code per user)
  'managerOverrideCodes': 'userId',

  // Chicken Run Settings: unique on businessId
  'chickenRunSettings': 'businessId',

  // Chicken Batches: unique on batchNumber
  'chickenBatches': 'batchNumber',

  // POS Terminal Config: unique on terminalId
  'posTerminalConfigs': 'terminalId',

  // Order Cancellations: unique on orderId (one cancellation per order)
  'orderCancellations': 'orderId',

  // Restaurant Credit Payments: unique on orderId (one credit record per order)
  'restaurantCreditPayments': 'orderId',

  // Issuing Authorities: global lookup table, unique on name
  'issuingAuthorities': 'name',

  // MBM-305: Vehicle Retirement Reasons — global lookup table, unique on name
  'vehicleRetirementReasons': 'name',

  // Prep Inventory Config: unique on (businessProductId, businessId)
  'menuItemInventoryConfigs': { fields: ['businessProductId', 'businessId'] },

  // Leave Policies: composite unique on umbrellaBusinessId + businessId
  'leavePolicies': { fields: ['umbrellaBusinessId', 'businessId'] },

  // Chat Message Recipients: composite unique on (messageId, userId)
  'chatMessageRecipients': { fields: ['messageId', 'userId'] },

  // Chat Message Dismissals: composite unique on (messageId, userId) — a
  // per-user "delete for me" on a system alert (MBM-304 follow-up)
  'chatMessageDismissals': { fields: ['messageId', 'userId'] },
  'chatMessageReactions': { fields: ['messageId', 'userId', 'emoji'] },

  // Chat Participants: composite unique on (roomId, userId), added
  // 2026-10-08 after duplicate rows were found flooding the chat list
  // (createMany's skipDuplicates had no constraint to dedupe against) —
  // restore must upsert by natural key too, not blind-insert.
  'chatParticipants': { fields: ['roomId', 'userId'] },

  // Warehouse Reference Locks: composite unique on (referenceType, referenceValue)
  'warehouseReferenceLocks': { fields: ['referenceType', 'referenceValue'] },

  // Warehouse Order Refs: composite unique on (orderNumber, trackingNumber)
  'warehouseOrderRefs': { fields: ['orderNumber', 'trackingNumber'] },

  // Weight Pricing Rules: composite unique on (businessId, categoryName, ruleType, purchaseType)
  'weightPricingRules': { fields: ['businessId', 'categoryName', 'ruleType', 'purchaseType'] },

  // AYLI Combo child tables: composite unique constraints
  'asYouLikeItComboSizes': { fields: ['comboId', 'sizeName'] },
  'asYouLikeItComboItems': { fields: ['comboId', 'poolItemId'] },

  // Smart display: unique constraints
  'displayProductConfigs': { fields: ['businessId', 'itemType', 'itemId'] },
  'displayGlobalSettings': 'businessId',

  // Daily Specials: unique constraints (MBM-237)
  'dailySpecialSchedule': { fields: ['businessId', 'dayOfWeek'] },
  'dailySpecialDayOverride': { fields: ['businessId', 'date'] },

  // AYLI Pricing Calibrations: unique on (comboId, version) (MBM-238)
  'ayliPricingCalibrations': { fields: ['comboId', 'version'] },

  // Policy Management: composite unique constraints
  'policyVersions': { fields: ['policyId', 'version'] },             // @@unique([policyId, version])
  'policyAcknowledgments': { fields: ['policyAssignmentId', 'userId'] }, // @@unique([policyAssignmentId, userId])

  // Vehicle Service business type (MBM-262)
  'vehicleServiceContractors': 'personId',       // Also unique on userId, but one-contractor-per-person is the primary natural key
  'vehicleServiceLabourRates': { fields: ['businessId', 'subcategoryId'] },
  'vehicleServiceContractorServices': { fields: ['contractorId', 'subcategoryId'] },
  'vehicleServiceJobs': 'orderId',                // Optional — falls through to id-based upsert when null
  'vehicleServiceContractorPayouts': 'paymentId',
  'vehicleServiceContractorPayoutItems': 'taskId',
  'vehicleServiceJobParts': 'partsRequestId',     // Optional — falls through to id-based upsert when null

  // Expense payment receipt reviews: unique on expensePaymentId
  'expensePaymentReceiptReviews': 'expensePaymentId',

  // R710 remote agents (MBM-272)
  'r710RemoteAgents': 'deviceRegistryId',
  'r710AgentRequestLog': 'jobId',

  // Workstation agents (MBM-275/283)
  'workstationAgentRequestLog': 'jobId',

  // Business Target & Cash-Flow Planning (MBM-288): unique constraints
  'businessTargetConfigs': 'businessId',
  'businessTargetDayAdjustments': { fields: ['businessId', 'date'] },
  'businessTradingSchedules': 'businessId',

  // EOD Allocation Skips: unique on (businessId, allocationType, configKey, eodDate)
  'eodAllocationSkips': { fields: ['businessId', 'allocationType', 'configKey', 'eodDate'] },
  'inventoryAlertAcknowledgements': { fields: ['businessId', 'alertKey'] }, // MBM-371
  'restaurantExpenseItems': { fields: ['businessId', 'nameKey'] },
  'restaurantExpenseTransactions': 'reference',
  'productExceptionReviews': { fields: ['businessId', 'catalogSource', 'productRefId', 'exceptionType'] },
  'pricingExceptionSettings': { fields: ['businessId'] },

  // MBM-294: Tags (unique per business+name), ImageTags (unique per image+tag)
  'tags': { fields: ['businessId', 'name'] },
  'imageTags': { fields: ['imageId', 'tagId'] },
  // MBM-295: ProductTags (unique per product+tag)
  'productTags': { fields: ['productId', 'tagId'] },
  // Attribute Options: unique per business+attributeKey+value (same
  // businessId-null-for-shared-presets convention as Tags above — the
  // businessType-scoped unique constraint isn't used as the match key here
  // either, for the same reason).
  'attributeOptions': { fields: ['businessId', 'attributeKey', 'value'] },
}

// (Composite unique and child dependency configs removed — replaced by ID remapping approach)

/**
 * Model name mappings (backup table names to Prisma model names)
 */
const TABLE_TO_MODEL_MAPPING: Record<string, string> = {
  'customerLaybys': 'customerLayby',
  'customerLaybyPayments': 'customerLaybyPayment',
  'customerDisplayAds': 'customerDisplayAd',
  'posTerminalConfigs': 'posTerminalConfig',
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
  // Business Loans
  'businessLoans': 'businessLoan',
  'businessLoanManagers': 'businessLoanManager',
  'businessLoanExpenses': 'businessLoanExpense',
  'businessLoanPreLockRepayments': 'businessLoanPreLockRepayment',
  'loanWithdrawalRequests': 'loanWithdrawalRequest',
  // Expense Account Auto Deposits / Rent Config
  'expenseAccountAutoDeposits': 'expenseAccountAutoDeposit',
  'businessRentConfigs': 'businessRentConfig',
  // Eco-Cash Conversions
  'ecocashConversions': 'ecocashConversion',
  // Notifications
  'appNotifications': 'appNotification',
  // Prep Inventory (MBM-183)
  'menuItemInventoryConfigs': 'menuItemInventoryConfig',
  'menuItemInventoryBatches': 'menuItemInventoryBatch',
  // Salesperson EOD Reports (MBM-187)
  'salespersonEodReports': 'salespersonEodReport',
  // Restaurant Delivery (MBM-184) — plural model names, direct match via fallback; child tables need explicit mapping
  'assetCategories': 'assetCategory',
  'businessAssets': 'businessAsset',
  'assetDepreciationEntries': 'assetDepreciationEntry',
  'assetMaintenanceLogs': 'assetMaintenanceLog',
  'assetImages': 'assetImage',
  // Expiry Tracking (MBM-186)
  'itemExpiryBatches': 'itemExpiryBatch',
  'expiryActions': 'expiryAction',
  // Payment Cancellation & Manager Override (MBM-192)
  'managerOverrideLogs': 'managerOverrideLog',
  'orderCancellations': 'orderCancellation',
  // Policy Management (MBM-189)
  'policyTemplates': 'policyTemplate',
  'policies': 'policy',
  'policyVersions': 'policyVersion',
  'policyAssignments': 'policyAssignment',
  'policyAcknowledgments': 'policyAcknowledgment',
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
  // Smart Customer Display configs (MBM-232) — model name is singular (DisplayProductConfig)
  'displayProductConfigs': 'displayProductConfig',
  // Business Target & Cash-Flow Planning (MBM-288) — model names are singular
  'businessTargetConfigs': 'businessTargetConfig',
  'businessTargetCommitments': 'businessTargetCommitment',
  'businessTargetDayAdjustments': 'businessTargetDayAdjustment',
  'businessTradingSchedules': 'businessTradingSchedule',
}

/**
 * Model name mappings (snake_case to camelCase)
 */
function findPrismaModelName(prisma: AnyPrismaClient, name: string): string {
  // Check explicit mappings first (handles plural → singular conversions)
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
 * Restore data from backup using upsert operations
 * This ensures deterministic results - same backup = same database state
 *
 * Features:
 * - Batch processing to prevent timeouts
 * - Progress callbacks for UI updates
 * - Error tracking without stopping restore
 * - Proper dependency ordering
 */
export async function restoreCleanBackup(
  prisma: AnyPrismaClient,
  backupData: any,
  options: {
    onProgress?: (model: string, processed: number, total: number) => void
    onError?: (model: string, recordId: string | undefined, error: string) => void
    batchSize?: number // Number of records to process in each batch
    // MBM-334: when this returns true the restore stops before the next record
    // (records already written stay — there is no rollback)
    shouldStop?: () => boolean
  } = {}
): Promise<{
  success: boolean
  processed: number
  errors: number
  errorLog: Array<{ model: string; recordId?: string; error: string }>
  skippedRecords: number
  skippedReasons: {
    foreignKeyErrors: number
    validationErrors: number
    otherErrors: number
  }
  modelCounts: Record<string, { attempted: number; successful: number; skipped: number }>
  deviceMismatch?: boolean
  skippedDeviceData?: boolean
}> {
  const { onProgress, onError, batchSize = 100, shouldStop } = options

  /**
   * Retry any DB operation that fails with "Unknown argument `field`".
   * Backup data may contain fields added after the Prisma client was generated,
   * or fields removed in later migrations. Auto-strip and retry up to 15 times.
   */
  async function withUnknownFieldRetry<T>(
    record: Record<string, any>,
    fn: (r: Record<string, any>) => Promise<T>
  ): Promise<T> {
    const current = { ...record }
    for (let attempt = 0; attempt < 15; attempt++) {
      try {
        return await fn(current)
      } catch (err: any) {
        const msg: string = err?.message || ''
        const match = msg.match(/Unknown argument `([^`]+)`/)
        if (match) {
          delete current[match[1]]
          continue
        }
        throw err
      }
    }
    throw new Error('withUnknownFieldRetry: too many unknown fields stripped — aborting record')
  }

  let totalProcessed = 0
  let totalErrors = 0
  let totalSkipped = 0
  const errorLog: Array<{ model: string; recordId?: string; error: string }> = []
  const skippedReasons = {
    foreignKeyErrors: 0,
    validationErrors: 0,
    otherErrors: 0
  }
  const modelCounts: Record<string, { attempted: number; successful: number; skipped: number }> = {}

  console.log('[restore-clean] Starting restore process...')
  console.log('[restore-clean] Backup version:', backupData.metadata?.version)
  console.log('[restore-clean] Backup timestamp:', backupData.metadata?.timestamp)
  console.log('[restore-clean] Batch size:', batchSize)

  // === DEVICE DETECTION ===
  // Check if backup is from same device or different device
  const currentNodeId = getCurrentNodeId()
  const backupSourceNodeId = backupData.metadata?.sourceNodeId
  const isSameDevice = currentNodeId === backupSourceNodeId
  const hasDeviceData = backupData.deviceData && Object.keys(backupData.deviceData).length > 0

  console.log('[restore-clean] Device Detection:')
  console.log('  Current Device Node ID:', currentNodeId)
  console.log('  Backup Source Node ID:', backupSourceNodeId)
  console.log('  Same Device Restore:', isSameDevice ? 'YES' : 'NO')
  console.log('  Has Device Data:', hasDeviceData ? 'YES' : 'NO')

  let skippedDeviceData = false

  if (!isSameDevice && hasDeviceData) {
    console.warn('[restore-clean] ⚠️  DEVICE MISMATCH DETECTED')
    console.warn('[restore-clean] Backup is from a different device')
    console.warn('[restore-clean] Device-specific sync data will be SKIPPED')
    console.warn('[restore-clean] Only business data will be restored')
    skippedDeviceData = true
  }

  // Determine which data to restore
  const dataSources: Array<{ source: any; sourceType: 'business' | 'device' }> = []

  // Always restore business data
  dataSources.push({ source: backupData.businessData || backupData, sourceType: 'business' })

  // Only restore device data if same device
  if (isSameDevice && hasDeviceData) {
    console.log('[restore-clean] Including device-specific data (same device restore)')
    dataSources.push({ source: backupData.deviceData, sourceType: 'device' })
  }

  // === ID REMAPPING for all restores (cross-machine AND same-device re-seeded databases) ===
  // Reference data (domains, categories, etc.) may exist in the target DB with different IDs
  // but the same unique key values — this happens after a DB re-seed or cross-machine restore.
  // We build a mapping: backup_id → target_id. Then for every record being restored, we remap
  // FK fields to use the target's IDs. This preserves ALL target data and prevents P2002/P2003
  // errors from ID mismatches in reference tables.
  const idRemap: Map<string, string> = new Map()
  // MBM-314 — backup direct-room id → its directKey, stamped onto every
  // restored direct room (older backups predate the column, and a NULL
  // would otherwise overwrite the key of the room it's remapped onto).
  const directKeyByBackupRoomId: Map<string, string> = new Map()

  {
    console.log('[restore-clean] Building ID remap for reference data (same-device and cross-machine)...')
    const bd = backupData.businessData || backupData

    // Build remap for tables with single-field unique constraints (name-based)
    const SINGLE_UNIQUE_REMAP: Record<string, string> = {
      'expenseDomains': 'name',
      'projectTypes': 'name',
      'benefitTypes': 'name',
      'compensationTypes': 'name',
      'jobTitles': 'title',
      'permissions': 'name',
    }

    for (const [tableName, uniqueField] of Object.entries(SINGLE_UNIQUE_REMAP)) {
      const backupRecords = bd[tableName]
      if (!backupRecords || !Array.isArray(backupRecords) || backupRecords.length === 0) continue

      const modelName = findPrismaModelName(prisma, tableName)
      const model = prisma[modelName]
      if (!model || typeof model.findFirst !== 'function') continue

      for (const record of backupRecords) {
        if (!record.id || !record[uniqueField]) continue
        try {
          const existing = await model.findFirst({
            where: { [uniqueField]: record[uniqueField] },
            select: { id: true }
          })
          if (existing && existing.id !== record.id) {
            idRemap.set(record.id, existing.id)
          }
        } catch { /* skip on error */ }
      }
    }

    // Build remap for tables with composite unique constraints
    const COMPOSITE_UNIQUE_REMAP: Record<string, string[]> = {
      'inventoryDomains': ['name', 'businessType'],    // @@unique([name, businessType])
      'businessCategories': ['businessType', 'name'],  // domainId excluded — it may itself be remapped
      'expenseCategories': ['name'],                    // domainId excluded — may be remapped
      'inventorySubcategories': ['name'],               // categoryId excluded — may be remapped
      'expenseSubcategories': ['name'],                 // categoryId excluded — may be remapped
      'expenseSubSubcategories': ['name'],              // subcategoryId excluded — may be remapped
      // Meal program — participants and eligible items can be re-created with different IDs
      'mealProgramParticipants': ['businessId', 'employeeId'],  // @@unique([businessId, employeeId])
      'mealProgramEligibleItems': ['businessId', 'productId'],  // @@unique([businessId, productId])
    }

    // Process in dependency order so parent remaps are available for children
    const REMAP_ORDER = [
      'inventoryDomains',
      'businessCategories', 'expenseCategories', 'inventorySubcategories', 'expenseSubcategories', 'expenseSubSubcategories',
      'mealProgramParticipants', 'mealProgramEligibleItems',
    ]

    for (const tableName of REMAP_ORDER) {
      const uniqueFields = COMPOSITE_UNIQUE_REMAP[tableName]
      if (!uniqueFields) continue

      const backupRecords = bd[tableName]
      if (!backupRecords || !Array.isArray(backupRecords) || backupRecords.length === 0) continue

      const modelName = findPrismaModelName(prisma, tableName)
      const model = prisma[modelName]
      if (!model || typeof model.findFirst !== 'function') continue

      for (const record of backupRecords) {
        if (!record.id) continue

        // Build where clause using unique fields + any FK fields (remapped)
        const whereClause: Record<string, any> = {}
        let hasAllFields = true

        // Add the simple unique fields
        for (const field of uniqueFields) {
          if (record[field] !== undefined && record[field] !== null) {
            whereClause[field] = record[field]
          } else {
            hasAllFields = false
            break
          }
        }

        // Add FK fields (remapped) for more precise matching
        if (tableName === 'businessCategories' && record.domainId) {
          whereClause.domainId = idRemap.get(record.domainId) || record.domainId
        }
        if (tableName === 'expenseCategories' && record.domainId) {
          whereClause.domainId = idRemap.get(record.domainId) || record.domainId
        }
        if (tableName === 'inventorySubcategories' && record.categoryId) {
          whereClause.categoryId = idRemap.get(record.categoryId) || record.categoryId
        }
        if (tableName === 'expenseSubcategories' && record.categoryId) {
          whereClause.categoryId = idRemap.get(record.categoryId) || record.categoryId
        }
        if (tableName === 'expenseSubSubcategories' && record.subcategoryId) {
          whereClause.subcategoryId = idRemap.get(record.subcategoryId) || record.subcategoryId
        }
        // mealProgramParticipants and mealProgramEligibleItems use their own fields directly
        // (businessId and employeeId/productId are top-level IDs that should match)

        if (!hasAllFields) continue

        try {
          const existing = await model.findFirst({
            where: whereClause,
            select: { id: true }
          })
          if (existing && existing.id !== record.id) {
            idRemap.set(record.id, existing.id)
          }
        } catch { /* skip on error */ }
      }
    }

    // MBM-314 — direct (1:1) chat rooms: one room per pair of users. Rooms
    // were blindly upserted by id, so restoring a pre-merge backup (or one
    // from another system with its own direct room for the same pair)
    // re-created duplicate conversations. Map every backup direct room onto
    // the target's existing room for that pair (or the first such room in
    // this backup); the generic FK remap below then points its messages
    // and participants there.
    const backupChatRooms: any[] = Array.isArray(bd.chatRooms) ? bd.chatRooms : []
    const backupChatParticipants: any[] = Array.isArray(bd.chatParticipants) ? bd.chatParticipants : []
    if (backupChatRooms.length > 0 && backupChatParticipants.length > 0) {
      const usersByRoom = new Map<string, Set<string>>()
      for (const p of backupChatParticipants) {
        if (!p.roomId || !p.userId) continue
        if (!usersByRoom.has(p.roomId)) usersByRoom.set(p.roomId, new Set())
        usersByRoom.get(p.roomId)!.add(p.userId)
      }
      const canonicalByPair = new Map<string, string>()
      const directRooms = backupChatRooms
        .filter(r => r.type === 'direct' && r.id)
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      for (const room of directRooms) {
        const users = usersByRoom.get(room.id)
        if (!users || users.size !== 2) continue
        const [a, b] = Array.from(users).sort()
        const pairKey = `${a}:${b}` // same format as directRoomKey() in lib/chat/rooms.ts
        directKeyByBackupRoomId.set(room.id, pairKey)
        let canonicalId = canonicalByPair.get(pairKey)
        if (!canonicalId) {
          try {
            canonicalId = (await prisma.chatRooms.findUnique({ where: { directKey: pairKey }, select: { id: true } }))?.id
          } catch { /* skip on error */ }
          // Fallback: an existing direct room for this pair that has no key yet.
          if (!canonicalId) {
            try {
              const existing = await prisma.chatRooms.findMany({
                where: { type: 'direct', AND: [{ chat_participants: { some: { userId: a } } }, { chat_participants: { some: { userId: b } } }] },
                include: { chat_participants: { select: { userId: true } } },
                orderBy: { createdAt: 'asc' },
              })
              canonicalId = existing.find((r: any) => new Set(r.chat_participants.map((p: any) => p.userId)).size === 2)?.id
            } catch { /* skip on error */ }
          }
          canonicalId = canonicalId || room.id
          canonicalByPair.set(pairKey, canonicalId)
        }
        if (canonicalId !== room.id) idRemap.set(room.id, canonicalId)
      }
    }

    console.log(`[restore-clean] ID remap built: ${idRemap.size} IDs need remapping`)
    if (VERBOSE_LOGGING) {
      for (const [from, to] of idRemap) {
        console.log(`  ${from} → ${to}`)
      }
    }
  }

  // Track self-referential updates for second pass
  const selfRefUpdates: Array<{ tableName: string; recordId: string; updates: Record<string, any> }> = []

  // Process each data source
  for (const { source, sourceType } of dataSources) {
    console.log(`[restore-clean] Processing ${sourceType} data...`)

    // Process each table in dependency order
    for (const tableName of RESTORE_ORDER) {
      const data = source[tableName]

      if (!data || !Array.isArray(data) || data.length === 0) {
        continue
      }

      const modelName = findPrismaModelName(prisma, tableName)
      const model = prisma[modelName]

      if (!model || typeof model.upsert !== 'function') {
        console.warn(`[restore-clean] Model ${modelName} not found or doesn't support upsert`)
        continue
      }

      console.log(`[restore-clean] Restoring ${tableName}: ${data.length} records`)

      // Check if this table has self-referential FKs
      const selfRefFields = SELF_REFERENTIAL_TABLES[tableName] || []
      const hasSelfRef = selfRefFields.length > 0

      // Check if this table has unique constraints on non-ID fields
      const uniqueConstraint = UNIQUE_CONSTRAINT_FIELDS[tableName]

      if (hasSelfRef) {
        console.log(`[restore-clean] ${tableName} has self-referential FK(s): ${selfRefFields.join(', ')} - using two-pass restore`)
      }

      // Initialize model counts
      if (!modelCounts[tableName]) {
        modelCounts[tableName] = { attempted: 0, successful: 0, skipped: 0 }
      }

      // Process records in batches to prevent timeouts
      const totalRecords = data.length
      for (let batchStart = 0; batchStart < totalRecords; batchStart += batchSize) {
        const batchEnd = Math.min(batchStart + batchSize, totalRecords)
        const batch = data.slice(batchStart, batchEnd)

        if (VERBOSE_LOGGING) console.log(`[restore-clean] Processing ${tableName} batch: ${batchStart + 1}-${batchEnd}/${totalRecords}`)

        // Clean nested relations from records (backup should be flat)
        const cleanedBatch = batch.map((record: any) => {
          const cleaned = { ...record }
          // Remove common nested relation fields
          delete cleaned.product_variants
          delete cleaned.product_images
          delete cleaned.product_attributes
          delete cleaned.business_products
          delete cleaned.businesses
          delete cleaned.users
          delete cleaned.r710_tokens
          delete cleaned.wifi_tokens
          delete cleaned.menu_items
          // NOTE: Do NOT add generic array-field removal here.
          // Json columns (e.g. MealProgramTransactions.itemsSummary) store arrays as
          // valid scalar data. Removing all arrays would silently strip those values
          // and cause "Argument X is missing" errors from Prisma.

          // Convert JSON-serialized Buffer objects back to real Buffers
          // This handles bytea columns (e.g. images.data) that were serialized via JSON.stringify
          for (const [key, value] of Object.entries(cleaned)) {
            if (value && typeof value === 'object' && (value as any).type === 'Buffer' && Array.isArray((value as any).data)) {
              (cleaned as any)[key] = Buffer.from((value as any).data)
            }
          }

          // writeCleanBackupStream (formatVersion 2) encodes bytea columns as
          // base64 instead of {type:"Buffer",data:[...]} (roughly a third of
          // the size for the same bytes) - decode back to a real Buffer here.
          // Without this, Prisma would silently accept the raw base64 STRING
          // into the bytea column with no error, corrupting the stored bytes.
          if ((cleaned as any).__encoding === 'base64' && typeof (cleaned as any).data === 'string') {
            (cleaned as any).data = Buffer.from((cleaned as any).data, 'base64')
          }
          delete (cleaned as any).__encoding

          return cleaned
        })

        for (let i = 0; i < cleanedBatch.length; i++) {
          // MBM-334: checked outside the per-record try so a stop isn't swallowed
          if (shouldStop?.()) throw new Error('RESTORE_STOPPED_BY_USER')
          const record = cleanedBatch[i]
          const globalIndex = batchStart + i
          let recordId = record.id

          modelCounts[tableName].attempted++

          if (!recordId && tableName !== 'receiptSequences') {
            console.warn(`[restore-clean] Record in ${tableName} has no ID, skipping`)
            totalErrors++
            totalSkipped++
            modelCounts[tableName].skipped++
            skippedReasons.validationErrors++
            errorLog.push({
              model: tableName,
              recordId: undefined,
              error: 'Record has no ID'
            })
            continue
          }

          try {
            // Prepare record for insert
            let recordToInsert = { ...record }

            // For self-referential tables: nullify self-ref FKs for first pass
            // and queue update for second pass
            if (hasSelfRef) {
              const selfRefValues: Record<string, any> = {}
              for (const field of selfRefFields) {
                if (record[field] != null) {
                  selfRefValues[field] = record[field]
                  recordToInsert[field] = null  // Nullify for first pass
                }
              }
              // Queue update for second pass if there are self-ref values
              if (Object.keys(selfRefValues).length > 0) {
                selfRefUpdates.push({
                  tableName,
                  recordId,
                  updates: selfRefValues
                })
              }
            }

            // === FK REMAPPING ===
            // For cross-machine restores, remap FK fields that reference IDs from the
            // source machine to the corresponding IDs on the target machine.
            // Also remap the record's own ID if it's in the mapping (i.e., the target
            // already has a record with the same unique key but different ID).
            if (tableName === 'chatRooms' && directKeyByBackupRoomId.has(recordToInsert.id)) {
              recordToInsert.directKey = directKeyByBackupRoomId.get(recordToInsert.id)
            }

            if (idRemap.size > 0) {
              // Remap the record's own ID if needed
              const remappedId = idRemap.get(recordToInsert.id)
              if (remappedId) {
                recordToInsert.id = remappedId
              }

              // Remap all FK fields (any field ending in 'Id' except 'id' itself)
              for (const key of Object.keys(recordToInsert)) {
                if (key !== 'id' && key.endsWith('Id') && typeof recordToInsert[key] === 'string') {
                  const remapped = idRemap.get(recordToInsert[key])
                  if (remapped) {
                    recordToInsert[key] = remapped
                  }
                }
              }

              // Update recordId to match the remapped ID for upsert where clauses
              recordId = recordToInsert.id
            }

            // Use upsert to create or update
            // IMPORTANT: Preserves original IDs and timestamps
            // - create: record → Uses original ID, createdAt, updatedAt
            // - update: record → Explicitly provides updatedAt, overriding @updatedAt directive
            // This ensures restored data matches source database exactly

            // Special handling for models with composite unique constraints
            // CRITICAL: For tables with composite unique keys, we must preserve the backup's ID
            // because child records reference it. If an existing record has a different ID,
            // we must delete it first and recreate with the backup's ID.

            if (tableName === 'emojiLookup') {
              // EmojiLookup has unique constraint on [emoji, description]
              // This table has no child references, so simple upsert is fine
              await withUnknownFieldRetry(recordToInsert, r => model.upsert({
                where: { emoji_description: { emoji: record.emoji, description: record.description } },
                create: r,
                update: r
              }))
            } else if (tableName === 'receiptSequences') {
              // ReceiptSequences has composite PK (businessId, date) — no id field
              await withUnknownFieldRetry(recordToInsert, r => model.upsert({
                where: { businessId_date: { businessId: r.businessId, date: r.date } },
                create: r,
                update: { lastSequence: r.lastSequence, updatedAt: r.updatedAt }
              }))
            } else if (tableName === 'r710Wlans') {
              // R710Wlans has unique constraint on [deviceRegistryId, wlanId]
              // CRITICAL: r710TokenConfigs references r710Wlans.id, so we must preserve backup ID
              const existing = await model.findFirst({
                where: {
                  deviceRegistryId: recordToInsert.deviceRegistryId,
                  wlanId: recordToInsert.wlanId
                }
              })

              if (existing && existing.id !== record.id) {
                if (VERBOSE_LOGGING) console.log(`[restore-clean] r710Wlans: Replacing existing record (${existing.id}) with backup record (${record.id})`)
                await model.delete({ where: { id: existing.id } })
                await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
              } else if (existing) {
                await withUnknownFieldRetry(recordToInsert, r => model.update({ where: { id: existing.id }, data: r }))
              } else {
                await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
              }
            } else if (tableName === 'r710BusinessIntegrations') {
              const existing = await model.findFirst({
                where: { businessId: recordToInsert.businessId, deviceRegistryId: recordToInsert.deviceRegistryId }
              })
              if (existing && existing.id !== record.id) {
                if (VERBOSE_LOGGING) console.log(`[restore-clean] r710BusinessIntegrations: Replacing existing record (${existing.id}) with backup record (${record.id})`)
                await model.delete({ where: { id: existing.id } })
                await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
              } else if (existing) {
                await withUnknownFieldRetry(recordToInsert, r => model.update({ where: { id: existing.id }, data: r }))
              } else {
                await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
              }
            } else if (tableName === 'r710BusinessTokenMenuItems') {
              const existing = await model.findFirst({
                where: { businessId: recordToInsert.businessId, tokenConfigId: recordToInsert.tokenConfigId }
              })
              if (existing && existing.id !== recordId) {
                if (VERBOSE_LOGGING) console.log(`[restore-clean] r710BusinessTokenMenuItems: Replacing existing record (${existing.id}) with backup record (${recordId})`)
                await model.delete({ where: { id: existing.id } })
                await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
              } else if (existing) {
                await withUnknownFieldRetry(recordToInsert, r => model.update({ where: { id: existing.id }, data: r }))
              } else {
                await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
              }
            } else if (tableName === 'businessTokenMenuItems') {
              const existing = await model.findFirst({
                where: { businessId: recordToInsert.businessId, tokenConfigurationId: recordToInsert.tokenConfigurationId }
              })
              if (existing && existing.id !== recordId) {
                if (VERBOSE_LOGGING) console.log(`[restore-clean] businessTokenMenuItems: Replacing existing record (${existing.id}) with backup record (${recordId})`)
                await model.delete({ where: { id: existing.id } })
                await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
              } else if (existing) {
                await withUnknownFieldRetry(recordToInsert, r => model.update({ where: { id: existing.id }, data: r }))
              } else {
                await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
              }
            } else if (tableName === 'employeeBusinessAssignments') {
              const existing = await model.findFirst({
                where: { employeeId: recordToInsert.employeeId, businessId: recordToInsert.businessId }
              })
              if (existing && existing.id !== recordId) {
                if (VERBOSE_LOGGING) console.log(`[restore-clean] employeeBusinessAssignments: Replacing existing record (${existing.id}) with backup record (${recordId})`)
                await model.delete({ where: { id: existing.id } })
                await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
              } else if (existing) {
                await withUnknownFieldRetry(recordToInsert, r => model.update({ where: { id: existing.id }, data: r }))
              } else {
                await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
              }
            } else if (tableName === 'businessMemberships') {
              const existing = await model.findFirst({
                where: { userId: recordToInsert.userId, businessId: recordToInsert.businessId }
              })
              if (existing && existing.id !== recordId) {
                if (VERBOSE_LOGGING) console.log(`[restore-clean] businessMemberships: Replacing existing record (${existing.id}) with backup record (${recordId})`)
                await model.delete({ where: { id: existing.id } })
                await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
              } else if (existing) {
                await withUnknownFieldRetry(recordToInsert, r => model.update({ where: { id: existing.id }, data: r }))
              } else {
                await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
              }
            } else if (tableName === 'userPermissions') {
              const existing = await model.findFirst({
                where: { userId: recordToInsert.userId, permissionId: recordToInsert.permissionId }
              })
              if (existing && existing.id !== recordId) {
                if (VERBOSE_LOGGING) console.log(`[restore-clean] userPermissions: Replacing existing record (${existing.id}) with backup record (${recordId})`)
                await model.delete({ where: { id: existing.id } })
                await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
              } else if (existing) {
                await withUnknownFieldRetry(recordToInsert, r => model.update({ where: { id: existing.id }, data: r }))
              } else {
                await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
              }
            } else if (tableName === 'r710Tokens') {
              const existingById = await model.findUnique({ where: { id: record.id } })
              if (existingById) {
                await withUnknownFieldRetry(recordToInsert, r => model.update({ where: { id: record.id }, data: r }))
              } else {
                const existingByUsername = await model.findFirst({ where: { username: recordToInsert.username } })
                if (existingByUsername) {
                  if (VERBOSE_LOGGING) console.log(`[restore-clean] r710Tokens: Deleting existing record with username=${record.username} (${existingByUsername.id}) to restore backup record (${record.id})`)
                  await model.delete({ where: { id: existingByUsername.id } })
                }
                await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
              }
            } else if (tableName === 'wifiTokens') {
              const existing = await model.findFirst({ where: { token: recordToInsert.token } })
              if (existing && existing.id !== record.id) {
                if (VERBOSE_LOGGING) console.log(`[restore-clean] wifiTokens: Replacing existing record (${existing.id}) with backup record (${record.id})`)
                await model.delete({ where: { id: existing.id } })
                await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
              } else if (existing) {
                await withUnknownFieldRetry(recordToInsert, r => model.update({ where: { id: existing.id }, data: r }))
              } else {
                await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
              }
            } else if (tableName === 'businessRentConfigs') {
              // BusinessRentConfig has TWO @unique fields: businessId AND expenseAccountId.
              // On cross-machine restores the expenseAccountIds can be swapped between businesses,
              // causing circular unique-constraint failures when using update alone.
              // Fix: delete any record that conflicts on either unique field, then create fresh.
              const [existingByBiz, existingByExpAcc] = await Promise.all([
                model.findFirst({ where: { businessId: recordToInsert.businessId } }),
                model.findFirst({ where: { expenseAccountId: recordToInsert.expenseAccountId } }),
              ])
              const toDelete = new Set<string>()
              if (existingByBiz) toDelete.add(existingByBiz.id)
              if (existingByExpAcc) toDelete.add(existingByExpAcc.id)
              for (const deleteId of toDelete) {
                if (VERBOSE_LOGGING) console.log(`[restore-clean] businessRentConfigs: Removing conflicting record (${deleteId}) to restore backup record (${record.id})`)
                await model.delete({ where: { id: deleteId } }).catch(() => {})
              }
              await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
            } else if (uniqueConstraint) {
              if (typeof uniqueConstraint === 'string' && record[uniqueConstraint]) {
                const existing = await model.findFirst({ where: { [uniqueConstraint]: record[uniqueConstraint] } })
                if (existing) {
                  await withUnknownFieldRetry(recordToInsert, r => model.update({ where: { id: existing.id }, data: r }))
                } else {
                  await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
                }
              } else if (typeof uniqueConstraint === 'object' && uniqueConstraint.fields) {
                const whereClause: Record<string, any> = {}
                let hasAllFields = true
                // Match on the REMAPPED values (recordToInsert) — that's what
                // actually gets written, e.g. a chatParticipants row whose
                // roomId was remapped onto an existing direct room (MBM-314).
                for (const field of uniqueConstraint.fields) {
                  if (recordToInsert[field] !== undefined && recordToInsert[field] !== null) {
                    whereClause[field] = recordToInsert[field]
                  } else {
                    hasAllFields = false
                    break
                  }
                }
                if (hasAllFields) {
                  const existing = await model.findFirst({ where: whereClause })
                  if (existing) {
                    await withUnknownFieldRetry(recordToInsert, r => model.update({ where: { id: existing.id }, data: r }))
                  } else {
                    await withUnknownFieldRetry(recordToInsert, r => model.create({ data: r }))
                  }
                } else {
                  await withUnknownFieldRetry(recordToInsert, r => model.upsert({ where: { id: recordId }, create: r, update: r }))
                }
              } else {
                await withUnknownFieldRetry(recordToInsert, r => model.upsert({ where: { id: recordId }, create: r, update: r }))
              }
            } else {
              // Default: use id for upsert
              await withUnknownFieldRetry(recordToInsert, r => model.upsert({ where: { id: recordId }, create: r, update: r }))
            }

            totalProcessed++
            modelCounts[tableName].successful++

            // Report progress every 10 records or at end of batch
            if ((globalIndex + 1) % 10 === 0 || globalIndex + 1 === totalRecords) {
              if (onProgress) {
                onProgress(tableName, globalIndex + 1, totalRecords)
              }
            }
          } catch (error: any) {
            const errorMsg = error.message || 'Unknown error'
            const isForeignKeyError = error.code === 'P2003' || errorMsg.includes('Foreign key constraint')
            const isUniqueConstraintError = error.code === 'P2002' || errorMsg.includes('Unique constraint')

            if (isForeignKeyError) {
              // Skip records with missing foreign key references - they're likely from incomplete backup data
              console.warn(`[restore-clean] Skipping ${tableName} record ${recordId} due to missing foreign key reference`)
              totalSkipped++
              modelCounts[tableName].skipped++
              skippedReasons.foreignKeyErrors++
              continue
            }

            if (isUniqueConstraintError) {
              // Skip records that conflict on a non-ID unique field (e.g. display numbers like orderNumber,
              // customerNumber, sku). These are legitimate cross-server conflicts where the local record
              // (different GUID, same display number) takes precedence. Not a restore error.
              console.warn(`[restore-clean] Skipping ${tableName} record ${recordId} due to unique constraint conflict (local record preserved)`)
              totalSkipped++
              modelCounts[tableName].skipped++
              skippedReasons.validationErrors++
              continue
            }

            totalErrors++
            totalSkipped++
            modelCounts[tableName].skipped++
            skippedReasons.otherErrors++

          errorLog.push({
            model: tableName,
            recordId,
            error: errorMsg
          })

          if (onError) {
            onError(tableName, recordId, errorMsg)
          }

          console.error(`[restore-clean] Error restoring ${tableName} record ${recordId}:`, errorMsg)
        }
      }

      // Small delay between batches to prevent overwhelming the database
      if (batchEnd < totalRecords) {
        await new Promise(resolve => setTimeout(resolve, 10))
      }
    }

    // Final progress update for this model
    if (onProgress) {
      onProgress(tableName, totalRecords, totalRecords)
    }
  }

  } // End dataSources loop

  // === SECOND PASS: Update self-referential foreign keys ===
  if (selfRefUpdates.length > 0) {
    console.log(`[restore-clean] Second pass: updating ${selfRefUpdates.length} self-referential FK(s)...`)

    for (const { tableName, recordId, updates } of selfRefUpdates) {
      try {
        const modelName = findPrismaModelName(prisma, tableName)
        const model = prisma[modelName]

        if (model && typeof model.update === 'function') {
          // Remap IDs in self-ref updates for cross-machine restores
          const remappedRecordId = idRemap.get(recordId) || recordId
          const remappedUpdates: Record<string, any> = {}
          for (const [key, value] of Object.entries(updates)) {
            remappedUpdates[key] = (typeof value === 'string' && idRemap.get(value)) || value
          }

          await model.update({
            where: { id: remappedRecordId },
            data: remappedUpdates
          })
          console.log(`[restore-clean] Updated ${tableName} ${remappedRecordId} with self-ref FK: ${JSON.stringify(remappedUpdates)}`)
        }
      } catch (error: any) {
        const errorMsg = error.message || 'Unknown error'
        console.warn(`[restore-clean] Failed to update self-ref FK for ${tableName} ${recordId}: ${errorMsg}`)
        // Don't count as error - the record was created successfully, just the self-ref update failed
        // This can happen if the referenced record doesn't exist (data integrity issue in backup)
        errorLog.push({
          model: tableName,
          recordId,
          error: `Self-ref FK update failed: ${errorMsg}`
        })
      }
    }

    console.log(`[restore-clean] Second pass complete`)
  }

  console.log(`[restore-clean] Restore complete: ${totalProcessed} records processed, ${totalSkipped} skipped, ${totalErrors} errors`)
  console.log(`[restore-clean] Skip reasons: Foreign Keys=${skippedReasons.foreignKeyErrors}, Validation=${skippedReasons.validationErrors}, Other=${skippedReasons.otherErrors}`)

  return {
    success: totalErrors === 0,
    processed: totalProcessed,
    errors: totalErrors,
    errorLog,
    skippedRecords: totalSkipped,
    skippedReasons,
    modelCounts,
    deviceMismatch: !isSameDevice,
    skippedDeviceData
  }
}

/**
 * Validate backup data structure
 * Supports both v2.0 (flat) and v3.0 (structured) backup formats
 */
export function validateBackupData(backupData: any): {
  valid: boolean
  errors: string[]
} {
  const errors: string[] = []

  if (!backupData) {
    errors.push('Backup data is null or undefined')
    return { valid: false, errors }
  }

  if (!backupData.metadata) {
    errors.push('Backup metadata is missing')
  } else {
    if (!backupData.metadata.version) {
      errors.push('Backup version is missing')
    }
    if (!backupData.metadata.timestamp) {
      errors.push('Backup timestamp is missing')
    }

    // v3.0 specific validations
    if (backupData.metadata.version === '3.0') {
      if (!backupData.metadata.sourceNodeId) {
        errors.push('v3.0 backup missing sourceNodeId')
      }
      if (!backupData.metadata.backupType) {
        errors.push('v3.0 backup missing backupType')
      }
    }
  }

  // Check for at least some data
  // v3.0 has businessData object, v2.0 has flat structure
  if (backupData.businessData) {
    // v3.0 format
    const businessDataKeys = Object.keys(backupData.businessData)
    if (businessDataKeys.length === 0) {
      errors.push('Backup contains no business data tables')
    }
  } else {
    // v2.0 format (flat)
    const dataKeys = Object.keys(backupData).filter(k => k !== 'metadata' && k !== 'deviceData')
    if (dataKeys.length === 0) {
      errors.push('Backup contains no data tables')
    }
  }

  return {
    valid: errors.length === 0,
    errors
  }
}
