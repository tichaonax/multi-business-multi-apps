/**
 * MBM-384: licensable modules and which routes / pages belong to each.
 *
 * Enforced since phase 4: server.ts (src/lib/request-organization.ts) refuses
 * an organization's API calls (403) and pages (→ /unlicensed) for modules it
 * isn't licensed for; the menu and Find a page hide them; /system only offers
 * licensed business types. __tests__/licensing/module-map.test.ts fails when
 * a route, page or menu link isn't placed here (so a new feature can't ship
 * outside a module by accident); scripts/check-module-map.ts prints the table.
 */

export type ModuleCategory = 'core' | 'businessType' | 'feature' | 'system'

export interface ModuleDef {
  key: string
  name: string
  category: ModuleCategory
  description: string
  /** Modules that must also be licensed (turned on together) */
  requires?: string[]
  /** For business-type modules: the Businesses.type values it allows */
  businessTypes?: string[]
}

export const MODULES: ModuleDef[] = [
  // Always on (not licensable)
  { key: 'core', name: 'Core platform', category: 'core', description: 'Sign-in, users and permissions, businesses (settings only), dashboard, notifications, chat, profile, find a page, printing, suppliers, persons, own backups' },
  { key: 'pos', name: 'Point of sale', category: 'core', description: 'Universal POS, orders, customers, receipts, and the products needed to sell' },
  // Only the overall system administrator (never licensed to an organization)
  { key: 'system', name: 'System administration', category: 'system', description: 'Organizations, business registration, licences, demo seeding, test and debug endpoints' },

  // Business types
  { key: 'restaurant', name: 'Restaurant', category: 'businessType', businessTypes: ['restaurant'], description: 'Menu, kitchen, combos, daily specials, meal program, delivery' },
  { key: 'grocery', name: 'Grocery', category: 'businessType', businessTypes: ['grocery'], description: 'Grocery POS, weighing and scales, weight pricing' },
  { key: 'clothing', name: 'Clothing', category: 'businessType', businessTypes: ['clothing'], description: 'Clothing POS, bales, BOGO, labels, image pool' },
  { key: 'hardware', name: 'Hardware', category: 'businessType', businessTypes: ['hardware'], description: 'Hardware POS and stock' },
  { key: 'retail', name: 'Retail', category: 'businessType', businessTypes: ['retail', 'other'], description: 'General retail businesses' },
  { key: 'services', name: 'Services and consulting', category: 'businessType', businessTypes: ['services', 'consulting'], description: 'Service and consulting businesses' },
  { key: 'construction', name: 'Construction', category: 'businessType', businessTypes: ['construction'], description: 'Projects, stages, contractors, project types' },
  { key: 'home', name: 'Home / Household', category: 'businessType', businessTypes: ['home'], description: 'Household stock: where things are stored, taking out for use, medicine expiry, place labels' }, // MBM-408
  { key: 'vehicles', name: 'Vehicles (fleet)', category: 'businessType', businessTypes: ['vehicles'], description: 'Fleet, drivers, licences, maintenance, trips' },
  { key: 'vehicleService', name: 'Vehicle service (workshop)', category: 'feature', description: 'Workshop jobs, parts, service contractors and payouts' },
  { key: 'chickenRun', name: 'Farm: Chicken Run', category: 'feature', description: 'Batches, feed, medication, weights, mortality, livestock purchases' },

  // Features
  { key: 'inventory', name: 'Inventory', category: 'feature', description: 'Stock management beyond what the POS needs: definitions, bulk stock, transfers, expiry, barcodes, price changes' },
  { key: 'eod', name: 'EOD / cash-up', category: 'feature', description: 'End-of-day reports, cash-up, EOD payment batches, close books, salesperson shortfall' },
  { key: 'employeesHr', name: 'Employees and HR', category: 'feature', description: 'Employees, contracts, leave, benefits, disciplinary, job titles, clock-in, policies' },
  { key: 'payroll', name: 'Payroll', category: 'feature', requires: ['employeesHr'], description: 'Payroll, per diem, PAYE/ZIMRA, payslips, payment vouchers' },
  { key: 'expenseAccounts', name: 'Expense accounts and payees', category: 'feature', description: 'Expense accounts, payees, combo payment requests, receipts, expense reports, auto deposits' },
  { key: 'supplierPayments', name: 'Supplier payments', category: 'feature', description: 'Supplier payment requests and payments' },
  { key: 'pettyCash', name: 'Petty cash', category: 'feature', description: 'Petty cash requests and permissions' },
  { key: 'cashBucket', name: 'Cash Bucket and allocation', category: 'feature', description: 'Cash Bucket, cash allocation, allocation backlog, earmarked breakdown' },
  { key: 'loans', name: 'Loans and lending', category: 'feature', description: 'Business loans, lending, inter-business loans, loan repayments, rent account' },
  { key: 'businessAccounts', name: 'Business accounts', category: 'feature', description: 'Business account balances and transactions' },
  { key: 'assets', name: 'Assets', category: 'feature', description: 'Asset register, depreciation, maintenance' },
  { key: 'warehouse', name: 'Warehouse', category: 'feature', requires: ['inventory'], description: 'Warehouse batches, items, order references' },
  { key: 'stockTake', name: 'Stock take', category: 'feature', requires: ['inventory'], description: 'Stock take drafts and reports' },
  { key: 'laybys', name: 'Laybys', category: 'feature', description: 'Laybys, layby rules and automation' },
  { key: 'couponsPromos', name: 'Coupons and promotions', category: 'feature', description: 'Coupons, promotions, promo campaigns, rewards' },
  { key: 'customerDisplay', name: 'Customer display', category: 'feature', description: 'Customer-facing display, smart ads' },
  { key: 'wifiEsp32', name: 'Wi-Fi tokens: ESP32', category: 'feature', description: 'ESP32 Wi-Fi portal and token sales' },
  { key: 'wifiR710', name: 'Wi-Fi tokens: R710', category: 'feature', description: 'R710 Wi-Fi tokens, devices and remote agents' },
  { key: 'farmCameras', name: 'Farm cameras (Farm Control)', category: 'feature', description: 'Farm Control cameras, alerts and motion events' },
  { key: 'businessTargets', name: 'Business targets', category: 'feature', description: 'Sales targets and nightly recalculation' },
  { key: 'personalFinance', name: 'Personal finance', category: 'feature', description: 'Personal budgets and expenses' },
  { key: 'ecocash', name: 'EcoCash', category: 'feature', description: 'EcoCash payments, fees and conversions' },
]

/**
 * Path rules: [path prefix, module]. Segments match exactly, '*' matches any
 * one segment (e.g. a [businessId]). The rule with the most segments wins.
 * Applied to both API paths (/api/...) and page paths.
 */
export const PATH_RULES: [string, string][] = [
  // ── catch-all (the check script flags anything that only matches these) ──
  ['/', 'core'], ['/api', 'core'],
  // ── core, placed on purpose ──
  ['/admin', 'core'], ['/api/admin', 'core'], ['/business', 'core'], ['/api/business', 'core'], ['/api/businesses', 'core'],
  ['/auth', 'core'], ['/api/auth', 'core'], ['/chat', 'core'], ['/api/chat', 'core'], ['/dashboard', 'core'], ['/api/dashboard', 'core'],
  ['/profile', 'core'], ['/onboarding', 'core'], ['/unauthorized', 'core'], ['/unlicensed', 'core'], ['/api/organization', 'core'], ['/api/devices', 'core'], ['/api/health', 'core'], ['/api/version', 'core'], ['/api/public', 'core'],
  ['/api/images', 'core'], ['/api/notifications', 'core'], ['/api/user', 'core'], ['/api/users', 'core'], ['/api/user-sessions', 'core'],
  ['/api/print', 'core'], ['/api/printing', 'core'], ['/api/printers', 'core'], ['/api/network-printers', 'core'], ['/api/print-worker', 'core'], ['/api/qz', 'core'],
  ['/api/socket', 'core'], ['/api/suppliers', 'core'], ['/api/supplier-categories', 'core'], ['/api/persons', 'core'], ['/api/id-format-templates', 'core'],
  ['/api/manager-override', 'core'], ['/api/pending-tasks', 'core'], ['/api/audit', 'core'], ['/api/backup', 'core'], ['/reports', 'core'], ['/api/reports', 'core'],
  // ── point of sale (core) ──
  ['/universal', 'pos'], ['/api/universal', 'pos'], ['/api/pos', 'pos'], ['/api/orders', 'pos'], ['/api/products', 'pos'], ['/customers', 'pos'], ['/api/customers', 'pos'], ['/customer-requests', 'pos'], ['/api/customer-requests', 'pos'], // MBM-405
  ['/api/business/*/products', 'pos'], ['/api/business/orders', 'pos'], ['/reports/orders', 'pos'], ['/reports/cancellations', 'pos'], ['/api/reports/cancellations', 'pos'],
  ['/admin/invoices', 'pos'], ['/admin/products', 'pos'], ['/api/admin/products', 'pos'],
  // ── system administrator: creating admins and businesses moves to /system (MBM-384 B1) ──
  ['/system', 'system'], ['/api/system', 'system'],
  ['/api/admin/create-admin', 'system'], ['/api/admin/unseed-clothing', 'system'], ['/api/admin/unseed-contractors', 'system'], ['/api/admin/unseed-contracts', 'system'],
  ['/api/admin/unseed-grocery', 'system'], ['/api/admin/unseed-hardware', 'system'], ['/api/admin/unseed-restaurant', 'system'],
  // ── features found inside the shared areas ──
  ['/api/admin/trigger-vehicle-license-sweep', 'vehicles'], ['/admin/reverse-payments', 'expenseAccounts'], ['/api/business/*/expenses', 'expenseAccounts'],
  ['/admin/reports/cash-allocation-summary', 'cashBucket'], ['/api/business/*/allocation-backlog', 'cashBucket'],
  ['/admin/reports/reorder', 'inventory'], ['/api/universal/reports', 'inventory'], ['/api/global/inventory-add', 'inventory'], ['/api/global/inventory-lookup', 'inventory'], ['/api/global/user-businesses-for-inventory', 'inventory'],
  ['/api/business/*/loan-breakdown', 'loans'], ['/business/manage/lenders', 'loans'], ['/api/business/*/account', 'businessAccounts'],
  ['/api/business/*/promotions', 'couponsPromos'], ['/api/dashboard/eod-accounts', 'eod'],
  ['/api/business/*/r710-integration', 'wifiR710'], ['/api/business/*/r710-tokens', 'wifiR710'],
  ['/api/business/*/portal-integration', 'wifiEsp32'], ['/api/business/*/wifi-tokens', 'wifiEsp32'], ['/api/business/*/wifi-token-sales', 'wifiEsp32'],
  ['/api/business/*/wifi-flier-data', 'wifiEsp32'], ['/api/admin/mac-acl', 'wifiEsp32'], ['/api/ap', 'wifiEsp32'],
  // ── feature pages inside a business-type folder (/restaurant/coupons, /grocery/inventory, …): the feature's
  //    module, so they need both licences (the type, from the folder's layout, and the feature) ──
  ['/*/coupons', 'couponsPromos'], ['/*/promotions', 'couponsPromos'], ['/*/inventory', 'inventory'], ['/*/employees', 'employeesHr'],
  ['/*/r710-tokens', 'wifiR710'], ['/*/wifi-tokens', 'wifiEsp32'], ['/*/livestock-purchase', 'chickenRun'],
  // ── system administrator only ──
  ['/api/admin/seed', 'system'], ['/api/admin/seed-attendance', 'system'], ['/api/admin/seed-business-by-id', 'system'], ['/api/admin/seed-categories', 'system'],
  ['/api/admin/seed-clothing', 'system'], ['/api/admin/seed-clothing-bales', 'system'], ['/api/admin/seed-complete-demo', 'system'], ['/api/admin/seed-contractors', 'system'],
  ['/api/admin/seed-contracts', 'system'], ['/api/admin/seed-customers', 'system'], ['/api/admin/seed-demo-employees', 'system'], ['/api/admin/seed-demo-expenses', 'system'],
  ['/api/admin/seed-demo-orders', 'system'], ['/api/admin/seed-dev-data', 'system'], ['/api/admin/seed-expense-payments', 'system'], ['/api/admin/seed-grocery', 'system'],
  ['/api/admin/seed-hardware', 'system'], ['/api/admin/seed-meal-program', 'system'], ['/api/admin/seed-migration', 'system'], ['/api/admin/seed-promo-campaigns', 'system'],
  ['/api/admin/seed-realistic-employees', 'system'], ['/api/admin/seed-reference-data', 'system'], ['/api/admin/seed-restaurant', 'system'], ['/api/admin/seed-templates', 'core'],
  ['/api/admin/seed-test-data', 'system'], ['/api/admin/restore-demo-template', 'system'], ['/api/admin/demo-businesses', 'system'], ['/api/admin/cleanup-dev-data', 'system'],
  ['/api/admin/reset-data', 'system'], ['/api/admin/test-barcode-generator', 'system'], ['/admin/seed-templates', 'core'], // MBM-384 phase 4: an organization's own product templates
  ['/api/test-db', 'system'], ['/api/test-env', 'system'], ['/api/test-models', 'system'], ['/api/debug', 'system'], ['/debug', 'system'],
  // ── business types ──
  ['/restaurant', 'restaurant'], ['/api/restaurant', 'restaurant'], ['/api/admin/restaurant', 'restaurant'], ['/api/universal/menu-combos', 'restaurant'],
  ['/grocery', 'grocery'], ['/api/grocery', 'grocery'], ['/api/admin/grocery', 'grocery'], ['/api/scale', 'grocery'], ['/api/scale-config', 'grocery'], ['/api/weight-pricing-rules', 'grocery'],
  ['/clothing', 'clothing'], ['/api/clothing', 'clothing'], ['/api/admin/clothing', 'clothing'], ['/admin/clothing', 'clothing'],
  ['/api/reports/bale-cost-recovery', 'clothing'], ['/api/reports/bale-inventory', 'clothing'], ['/api/reports/bogo-sales', 'clothing'], ['/universal/image-gallery', 'clothing'],
  ['/hardware', 'hardware'], ['/api/hardware', 'hardware'], ['/api/admin/hardware', 'hardware'],
  ['/retail', 'retail'], ['/api/retail', 'retail'],
  ['/services', 'services'], ['/api/services', 'services'],
  ['/construction', 'construction'], ['/api/construction', 'construction'], ['/projects', 'construction'], ['/api/projects', 'construction'], ['/api/project-types', 'construction'],
  ['/contractors', 'construction'], ['/api/contractors', 'construction'], ['/api/contractor-categories', 'construction'], ['/api/admin/contractors', 'construction'], ['/admin/contractors', 'construction'],
  ['/vehicles', 'vehicles'], ['/api/vehicles', 'vehicles'], ['/driver', 'vehicles'], ['/api/driver', 'vehicles'], ['/api/driver-license-templates', 'vehicles'], ['/api/admin/drivers', 'vehicles'],
  ['/vehicle-service', 'vehicleService'], ['/api/vehicle-service', 'vehicleService'],
  ['/home', 'home'], ['/api/home-stock', 'home'], // MBM-408
  ['/chicken-run', 'chickenRun'], ['/api/chicken-run', 'chickenRun'], ['/api/livestock-purchase', 'chickenRun'],
  // ── features ──
  ['/inventory', 'inventory'], ['/api/inventory', 'inventory'], ['/business/inventory-categories', 'inventory'], ['/expiry', 'inventory'], ['/api/expiry', 'inventory'],
  ['/api/custom-bulk', 'inventory'], ['/api/reports/inventory-transfers', 'inventory'], ['/api/reports/price-changes', 'inventory'],
  ['/universal/barcode-management', 'inventory'], ['/api/universal/barcode-management', 'inventory'],
  ['/eod', 'eod'], ['/api/eod', 'eod'], ['/api/eod-payment-batches', 'eod'], ['/api/reports/eod-summary', 'eod'], ['/api/reports/eod-discrepancy', 'eod'],
  ['/reports/eod-discrepancy', 'eod'], ['/api/reports/salesperson-shortfall', 'eod'], ['/reports/salesperson-shortfall', 'eod'], ['/api/universal/close-books', 'eod'],
  ['/employees', 'employeesHr'], ['/api/employees', 'employeesHr'], ['/api/employee-assignments', 'employeesHr'], ['/api/contracts', 'employeesHr'],
  ['/api/benefit-types', 'employeesHr'], ['/api/compensation-types', 'employeesHr'], ['/api/disciplinary-actions', 'employeesHr'], ['/api/job-titles', 'employeesHr'],
  ['/api/leave-policy', 'employeesHr'], ['/api/clock-in', 'employeesHr'], ['/policies', 'employeesHr'], ['/api/policies', 'employeesHr'], ['/api/policy-templates', 'employeesHr'],
  ['/admin/benefits', 'employeesHr'], ['/admin/disciplinary', 'employeesHr'], ['/admin/job-titles', 'employeesHr'], ['/admin/policy-templates', 'employeesHr'], ['/api/admin/job-titles', 'employeesHr'],
  ['/api/admin/reset-clock-in', 'employeesHr'], ['/api/admin/regenerate-contract-pdfs', 'employeesHr'],
  ['/payroll', 'payroll'], ['/api/payroll', 'payroll'], ['/api/per-diem', 'payroll'], ['/api/payment-vouchers', 'payroll'], ['/admin/payroll', 'payroll'],
  ['/expense-accounts', 'expenseAccounts'], ['/payees', 'expenseAccounts'], ['/api/expense-account', 'expenseAccounts'], ['/api/expense-accounts', 'expenseAccounts'],
  ['/api/expense-account-payments', 'expenseAccounts'], ['/api/expense-categories', 'expenseAccounts'], ['/api/payees', 'expenseAccounts'], ['/api/payee-categories', 'expenseAccounts'],
  ['/api/auto-deposits', 'expenseAccounts'], ['/admin/categories', 'expenseAccounts'],
  ['/supplier-payments', 'supplierPayments'], ['/api/supplier-payments', 'supplierPayments'],
  ['/petty-cash', 'pettyCash'], ['/api/petty-cash', 'pettyCash'], ['/admin/petty-cash-permissions', 'pettyCash'], ['/api/admin/petty-cash-permissions', 'pettyCash'],
  ['/cash-bucket', 'cashBucket'], ['/api/cash-bucket', 'cashBucket'], ['/api/cash-allocation', 'cashBucket'], ['/business/manage/allocation-backlog', 'cashBucket'],
  ['/api/reports/earmarked-breakdown', 'cashBucket'], ['/reports/earmarked-breakdown', 'cashBucket'],
  ['/loans', 'loans'], ['/api/loans', 'loans'], ['/api/business-loans', 'loans'], ['/api/business/loans', 'loans'], ['/api/business/lenders', 'loans'],
  ['/api/business/available-borrowers', 'loans'], ['/api/business/available-lenders', 'loans'], ['/api/rent-account', 'loans'], ['/admin/loans', 'loans'], ['/business/manage/loans', 'loans'],
  ['/business-accounts', 'businessAccounts'], ['/api/business/balance', 'businessAccounts'],
  ['/assets', 'assets'], ['/api/assets', 'assets'],
  ['/warehouse', 'warehouse'], ['/api/warehouse', 'warehouse'],
  ['/api/stock-take', 'stockTake'], ['/admin/stock-take-drafts', 'stockTake'], ['/api/admin/stock-take-drafts', 'stockTake'],
  ['/business/laybys', 'laybys'], ['/api/laybys', 'laybys'], ['/api/layby-rules', 'laybys'], ['/api/layby-automation', 'laybys'],
  ['/api/coupons', 'couponsPromos'], ['/api/promotions', 'couponsPromos'], ['/universal/promos', 'couponsPromos'], ['/api/universal/promotions', 'couponsPromos'],
  ['/api/business/*/promo-campaigns', 'couponsPromos'], ['/api/business/*/customer-rewards', 'couponsPromos'], ['/api/customers/*/rewards', 'couponsPromos'], ['/api/reports/coupon-usage', 'couponsPromos'],
  ['/customer-display', 'customerDisplay'], ['/api/customer-display', 'customerDisplay'], ['/api/business/*/display-smart-ads', 'customerDisplay'],
  ['/wifi-portal', 'wifiEsp32'], ['/api/wifi-portal', 'wifiEsp32'], ['/api/esp32', 'wifiEsp32'], ['/api/admin/esp32-connected-clients', 'wifiEsp32'],
  ['/r710-portal', 'wifiR710'], ['/api/r710', 'wifiR710'], ['/api/admin/r710', 'wifiR710'], ['/api/admin/r710-connected-clients', 'wifiR710'],
  ['/cameras', 'farmCameras'], ['/api/farm-control', 'farmCameras'], ['/admin/farm-control', 'farmCameras'], ['/api/admin/farm-control', 'farmCameras'],
  ['/api/business-targets', 'businessTargets'],
  ['/personal', 'personalFinance'], ['/api/personal', 'personalFinance'], ['/admin/personal-finance', 'personalFinance'], ['/api/admin/personal-finance', 'personalFinance'],
  ['/api/ecocash-conversions', 'ecocash'], ['/api/reports/ecocash-conversions', 'ecocash'], ['/api/reports/eod-ecocash-transactions', 'ecocash'],
]

const RULES = PATH_RULES.map(([p, m]) => ({ segs: p.split('/').filter(Boolean), module: m }))

/** The most specific rule matching a path; `rule` is '/' or '/api' when only the catch-all matched */
export function matchPath(path: string): { module: string; rule: string } {
  const segs = path.split('?')[0].split('/').filter(Boolean)
  let best = { len: -1, module: 'core', rule: '/' }
  for (const r of RULES) {
    if (r.segs.length > segs.length || r.segs.length <= best.len) continue
    if (r.segs.every((s, i) => s === '*' || s === segs[i])) best = { len: r.segs.length, module: r.module, rule: '/' + r.segs.join('/') }
  }
  return { module: best.module, rule: best.rule }
}

/** Always on for every organization (not licensable) */
export const ALWAYS_ON = new Set(['core', 'pos'])

/** Business-type modules, by key */
const BUSINESS_TYPE_MODULES = new Set(MODULES.filter(m => m.category === 'businessType').map(m => m.key))

/**
 * Every module a path needs. A feature page inside a business-type folder
 * (e.g. /restaurant/coupons → couponsPromos) also needs that business type
 * (restaurant), so both are returned.
 */
export function modulesForPath(path: string): string[] {
  const own = matchPath(path).module
  const segs = path.split('?')[0].split('/').filter(Boolean)
  const top = matchPath('/' + segs.slice(0, segs[0] === 'api' ? 2 : 1).join('/')).module
  return top !== own && BUSINESS_TYPE_MODULES.has(top) ? [own, top] : [own]
}

/**
 * Is the path open, given the organization's licence states (ON / GRACE / OFF
 * per module key)? 'system' paths (demo seeding, test endpoints) are never
 * licensed to an organization. Returns the first module that is missing.
 */
export function missingModuleForPath(path: string, states: Record<string, string>): string | null {
  for (const m of modulesForPath(path)) {
    if (ALWAYS_ON.has(m)) continue
    if (m === 'system' || !states[m] || states[m] === 'OFF') return m
  }
  return null
}

/** The module a page or API path belongs to */
export const moduleForPath = (path: string): string => matchPath(path).module
