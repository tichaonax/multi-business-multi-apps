// MBM-382: every page in the side menu, in menu order, with who may see it.
// The desktop side menu, the phone side menu and 🔍 Find a page (Ctrl+K) are
// all drawn from this one list, so they can't drift apart.
//
// Adding a page to the menu? Add it here (nowhere else). `show` decides who
// sees it; the page itself must still check permissions on its own.

import { GALLERY_ENABLED_BUSINESS_TYPES } from '@/lib/image-gallery-config'

export type NavSectionId = 'business' | 'businessAlways' | 'financeOps' | 'financeOpsAlways' | 'tools' | 'employee' | 'admin'

/** What the rules need to know (built by useNavContext) */
export interface NavCtx {
  admin: boolean                       // system admin
  can: (perm: string) => boolean       // business permission in the current business (admins: always)
  canUser: (perm: string) => boolean   // user-level permission
  type: string | null                  // current business type, e.g. 'restaurant'
  businessId: string | null
  business: {
    name: string
    role?: string
    couponsEnabled?: boolean
    promosEnabled?: boolean
    requireSalespersonEod?: boolean
  } | null
  owner: boolean                       // business owner of the current business
  canManageSessions: boolean           // MBM-351
  pathname: string
  /** MBM-384: is the organization licensed for this page? (always true with no organizations) */
  licensed: (href: string) => boolean
  flags: {
    esp32: boolean; esp32Menu: boolean
    r710: boolean; r710Menu: boolean
    scale: boolean
    cashAllocApprover: boolean
    pettyCashApprove: boolean; pettyCashRequest: boolean
    grantedAccounts: number
    transferrableAccounts: boolean
    farmCameras: boolean
  }
}

export type NavBadge = 'pettyCash' | 'paymentRequests' | 'paymentBatches' | 'supplierPayments' | 'cashAlloc' | 'loanLocks'

export interface NavItem {
  id: string
  section: NavSectionId
  label: string
  emoji: string
  /** Where it goes (a function when it depends on the business / user / page) */
  href: string | ((c: NavCtx) => string)
  /** The path that marks it active in the menu, when not the href's own path */
  activePath?: string
  show: (c: NavCtx) => boolean
  /** 0 = a menu link, 1 = under the one above, 2 = under that */
  level?: 0 | 1 | 2
  /** Shown in the menu only while on a page under this path (still searchable) */
  onlyUnder?: string
  badge?: NavBadge
  /** A yellow dot when the scale isn't connected */
  scaleDot?: boolean
  /** Not a page: the menu runs this instead */
  action?: 'teamChat'
  /** Opened through navigateTo (shows the page-loading spinner) */
  spinner?: boolean
  /** Extra words for 🔍 Find a page */
  keywords?: string
  /** A placeholder the menu fills in itself (not a link) */
  slot?: 'grantedAccounts' | 'comingSoon'
}

export interface NavSectionDef {
  id: NavSectionId
  /** null: no header, always open */
  title: ((c: NavCtx) => string) | null
  show: (c: NavCtx) => boolean
}

const anyOf = (c: NavCtx, ...perms: string[]) => c.admin || perms.some(p => c.can(p))
const isType = (...types: string[]) => (c: NavCtx) => !!c.type && types.includes(c.type)
const and = (...fs: ((c: NavCtx) => boolean)[]) => (c: NavCtx) => fs.every(f => f(c))
const always = () => true

const OWN_BLOCK_TYPES = ['restaurant', 'grocery', 'clothing', 'hardware', 'services', 'vehicle_service', 'home']
/** MBM-408: shop-only pages (selling, POS stock reports, EOD) are left out of a Home business */
const notHome = (c: NavCtx) => c.type !== 'home'

export const NAV_SECTIONS: NavSectionDef[] = [
  { id: 'business', title: c => c.business?.name || 'Business', show: c => !!c.business },
  { id: 'businessAlways', title: null, show: c => !!c.business },
  {
    id: 'financeOps', title: () => 'Finance & Operations',
    show: c =>
      c.can('canAccessPersonalFinance') ||
      c.can('canAccessVehicles') || c.can('canLogDriverTrips') || c.can('canLogDriverMaintenance') ||
      c.can('canManagePersonalContractors') ||
      c.can('canManageEmployees') || c.can('canEditEmployees') || c.can('canManageBusinessUsers') ||
      c.admin || c.can('canAccessPayroll') || c.can('canAccessPayrollAccount') ||
      c.can('canViewExpenseReports') ||
      (c.can('canAccessExpenseAccount') && c.flags.grantedAccounts > 0) ||
      c.can('canViewPayees') ||
      c.can('canSetupPortalIntegration') ||
      c.can('canAccessFinancialData') ||
      c.can('canSubmitSupplierPaymentRequests') ||
      c.can('canViewSupplierPaymentQueue'),
  },
  { id: 'financeOpsAlways', title: null, show: always },
  { id: 'tools', title: () => 'Tools', show: always },
  {
    id: 'employee', title: () => 'Employee Management',
    show: c => ['canManageEmployees', 'canManageJobTitles', 'canEditEmployees', 'canManageBenefitTypes', 'canManageCompensationTypes', 'canManageDisciplinaryActions'].some(p => c.can(p)),
  },
  {
    id: 'admin', title: () => 'Administration',
    show: c => c.can('canManageBusinessUsers') || c.can('canManageBusinessSettings') || c.canManageSessions,
  },
]

// ── shared rules ──────────────────────────────────────────────────────────
const custDisplay = (c: NavCtx) => anyOf(c, 'canViewCustomerDisplay', 'canManageCustomerDisplay')
const salesReports = (c: NavCtx) => anyOf(c, 'canViewWifiReports', 'canAccessFinancialData')
const cashAlloc = (c: NavCtx) => anyOf(c, 'canRunCashAllocationReport') && c.flags.cashAllocApprover
const orders = (c: NavCtx) => anyOf(c, 'canEnterManualOrders', 'canAccessFinancialData')
const esp32Config = (c: NavCtx) => anyOf(c, 'canConfigureWifiTokens') && c.flags.esp32
const r710Config = (c: NavCtx) => anyOf(c, 'canConfigureWifiTokens') && c.flags.r710
const esp32Sales = (c: NavCtx) => anyOf(c, 'canSellWifiTokens') && c.flags.esp32 && c.flags.esp32Menu
const r710Sales = (c: NavCtx) => anyOf(c, 'canSellWifiTokens') && c.flags.r710 && c.flags.r710Menu
const vendorPurchase = (c: NavCtx) => anyOf(c, 'canManageInventory', 'canAccessFinancialData')
const posSettings = (c: NavCtx) => anyOf(c, 'canViewBusiness')
const services = (c: NavCtx) => anyOf(c, 'canViewServices')
const expenseReports = (c: NavCtx) => c.can('canViewExpenseReports')
const eodRequired = (c: NavCtx) => !!c.business?.requireSalespersonEod

/** The Wi-Fi links each business type's block ends with */
function wifiLinks(t: string, slug = t): NavItem[] {
  return [
    { id: `${t}-esp32-config`, section: 'business', label: 'ESP32 Menu Config', emoji: '📡', href: `/${slug}/wifi-tokens`, show: and(isType(t), esp32Config), keywords: 'wifi token menu' },
    { id: `${t}-r710-config`, section: 'business', label: 'R710 Menu Config', emoji: '📶', href: `/${slug}/r710-tokens`, show: and(isType(t), r710Config), keywords: 'wifi token menu' },
    { id: `${t}-esp32-sales`, section: 'business', label: 'ESP32 WiFi Sales', emoji: '🎫', href: '/wifi-portal/sales', show: and(isType(t), esp32Sales), keywords: 'wifi token sell' },
    { id: `${t}-r710-sales`, section: 'business', label: 'R710 WiFi Sales', emoji: '💵', href: '/r710-portal/sales', show: and(isType(t), r710Sales), keywords: 'wifi token sell' },
  ]
}

export const NAV_ITEMS: NavItem[] = [
  // ── Restaurant ──
  { id: 'res-pos', section: 'business', label: 'POS System', emoji: '🍽️', href: '/restaurant/pos', show: isType('restaurant'), keywords: 'till sell point of sale' },
  { id: 'res-menu-availability', section: 'business', label: 'Menu Availability', emoji: '🚫', href: '/restaurant/menu-availability', show: and(isType('restaurant'), custDisplay), keywords: 'sold out unavailable' },
  { id: 'res-delivery', section: 'business', label: 'Delivery Orders', emoji: '🛵', href: '/restaurant/delivery', activePath: '/restaurant/delivery$', show: and(isType('restaurant'), c => anyOf(c, 'canViewDeliveryQueue')) },
  { id: 'res-delivery-accounts', section: 'business', label: 'Delivery Accounts', emoji: '👥', href: '/restaurant/delivery/accounts', show: and(isType('restaurant'), c => anyOf(c, 'canManageDeliveryCredit', 'canManageDeliveryBlacklist')), keywords: 'credit blacklist' },
  { id: 'res-delivery-payments', section: 'business', label: 'Delivery Payments', emoji: '💰', href: '/restaurant/delivery/payments', show: and(isType('restaurant'), c => anyOf(c, 'canViewDeliveryReports')) },
  { id: 'res-reports', section: 'business', label: 'Sales Reports', emoji: '📊', href: '/restaurant/reports', show: and(isType('restaurant'), salesReports), keywords: 'end of day eod' },
  { id: 'res-cash-alloc', section: 'business', label: 'Cash Allocation', emoji: '💰', href: '/restaurant/reports/cash-allocation', show: and(isType('restaurant'), cashAlloc) },
  { id: 'res-orders', section: 'business', label: 'Orders', emoji: '📦', href: '/restaurant/orders', show: and(isType('restaurant'), orders) },
  { id: 'res-menu', section: 'business', label: 'Menu Management', emoji: '📋', href: '/restaurant/menu', show: isType('restaurant'), keywords: 'items prices' },
  { id: 'res-ayli-combos', section: 'business', label: 'AYLI Combos', emoji: '🥗', href: '/restaurant/ayc-combos', show: and(isType('restaurant'), c => c.flags.scale) },
  { id: 'res-ayli-pricing', section: 'business', label: 'AYLI Pricing', emoji: '💰', href: '/restaurant/ayli-pricing', show: and(isType('restaurant'), c => c.flags.scale) },
  { id: 'res-daily-special', section: 'business', label: "Today's Special", emoji: '⭐', href: '/restaurant/daily-special', show: and(isType('restaurant'), c => anyOf(c, 'canManageDailySpecial', 'canOverrideDailySpecial')), keywords: 'daily special' },
  { id: 'res-menu-numbers', section: 'business', label: 'Menu Numbers', emoji: '🔢', href: '/restaurant/manage/menu-numbers', show: and(isType('restaurant'), c => anyOf(c, 'canManageMenu')) },
  { id: 'res-inventory', section: 'business', label: 'Inventory', emoji: '📦', href: '/restaurant/inventory', activePath: '/restaurant/inventory$', show: and(isType('restaurant'), c => anyOf(c, 'canManageInventory')), keywords: 'stock' },
  { id: 'res-prep-init', section: 'business', label: 'Prep Initialization', emoji: '🍳', href: '/restaurant/inventory/initialize', show: and(isType('restaurant'), c => anyOf(c, 'canManageInventory')) },
  { id: 'res-prep-config', section: 'business', label: 'Prep Track Config', emoji: '⚙️', href: '/restaurant/inventory/config', show: and(isType('restaurant'), c => anyOf(c, 'canManageInventory')) },
  { id: 'res-services', section: 'business', label: 'Services', emoji: '🔧', href: '/services/list', show: and(isType('restaurant'), services) },
  ...wifiLinks('restaurant'),
  { id: 'res-meal-participants', section: 'business', label: 'Meal Program · Participants', emoji: '👥', href: '/restaurant/meal-program/participants', show: and(isType('restaurant'), c => anyOf(c, 'canManageEmployees', 'canManageMenu', 'canManageInventory')), keywords: 'staff meals' },
  { id: 'res-meal-items', section: 'business', label: 'Meal Program · Items', emoji: '🍱', href: '/restaurant/meal-program/eligible-items', show: and(isType('restaurant'), c => anyOf(c, 'canManageEmployees', 'canManageMenu', 'canManageInventory')), keywords: 'staff meals eligible' },
  { id: 'res-vendor-purchase', section: 'business', label: 'Vendor Purchase', emoji: '⚖️', href: '/restaurant/livestock-purchase', show: and(isType('restaurant'), vendorPurchase), scaleDot: true, keywords: 'livestock scale weigh' },
  { id: 'res-pos-settings', section: 'business', label: 'POS Settings', emoji: '⚙️', href: '/restaurant/settings/pos', show: and(isType('restaurant'), posSettings) },
  { id: 'res-customer-display', section: 'business', label: 'Customer Display Ads', emoji: '📺', href: '/restaurant/manage/customer-display', show: and(isType('restaurant'), custDisplay) },
  { id: 'res-display-settings', section: 'business', label: 'Display Settings', emoji: '⚙️', href: '/business/settings/display', show: and(isType('restaurant'), custDisplay), keywords: 'customer display' },

  // ── Grocery ──
  { id: 'gro-pos', section: 'business', label: 'POS System', emoji: '🛒', href: '/grocery/pos', show: isType('grocery'), keywords: 'till sell point of sale' },
  { id: 'gro-availability', section: 'business', label: 'Product Availability', emoji: '🚫', href: '/grocery/product-availability', show: and(isType('grocery'), custDisplay), keywords: 'sold out unavailable' },
  { id: 'gro-promotions', section: 'business', label: 'Promotional Sales', emoji: '🏷️', href: '/grocery/promotions', show: and(isType('grocery'), c => anyOf(c, 'canManagePromotions')), keywords: 'discount promo' },
  { id: 'gro-reports', section: 'business', label: 'Sales Reports', emoji: '📊', href: '/grocery/reports', show: and(isType('grocery'), salesReports), keywords: 'end of day eod' },
  { id: 'gro-cash-alloc', section: 'business', label: 'Cash Allocation', emoji: '💰', href: '/grocery/reports/cash-allocation', show: and(isType('grocery'), cashAlloc) },
  { id: 'gro-orders', section: 'business', label: 'Orders', emoji: '📦', href: '/grocery/orders', show: and(isType('grocery'), orders) },
  { id: 'gro-products', section: 'business', label: 'Products', emoji: '📦', href: '/grocery/products', show: isType('grocery') },
  { id: 'gro-inventory', section: 'business', label: 'Inventory', emoji: '📦', href: '/grocery/inventory', show: isType('grocery'), keywords: 'stock' },
  { id: 'gro-bales', section: 'business', label: 'Bales Inventory', emoji: '📦', href: '/grocery/inventory?tab=bales', activePath: '/grocery/inventory?tab=bales', show: isType('grocery') },
  { id: 'gro-services', section: 'business', label: 'Services', emoji: '🔧', href: '/services/list', show: and(isType('grocery'), services) },
  ...wifiLinks('grocery'),
  { id: 'gro-vendor-purchase', section: 'business', label: 'Vendor Purchase', emoji: '⚖️', href: '/grocery/livestock-purchase', show: and(isType('grocery'), vendorPurchase), scaleDot: true, keywords: 'livestock scale weigh' },
  { id: 'gro-pos-settings', section: 'business', label: 'POS Settings', emoji: '⚙️', href: '/grocery/settings/pos', show: and(isType('grocery'), posSettings) },
  { id: 'gro-customer-display', section: 'business', label: 'Customer Display', emoji: '📺', href: '/grocery/manage/customer-display', show: and(isType('grocery'), custDisplay), keywords: 'ads' },

  // ── Clothing ──
  { id: 'clo-pos', section: 'business', label: 'POS System', emoji: '👕', href: '/clothing/pos', show: isType('clothing'), keywords: 'till sell point of sale' },
  { id: 'clo-availability', section: 'business', label: 'Product Availability', emoji: '🚫', href: '/clothing/product-availability', show: and(isType('clothing'), custDisplay), keywords: 'sold out unavailable' },
  { id: 'clo-promotions', section: 'business', label: 'Promotional Sales', emoji: '🏷️', href: '/clothing/promotions', show: and(isType('clothing'), c => anyOf(c, 'canManagePromotions')), keywords: 'discount promo' },
  { id: 'clo-reports', section: 'business', label: 'Sales Reports', emoji: '📊', href: '/clothing/reports', show: and(isType('clothing'), salesReports), keywords: 'end of day eod' },
  { id: 'clo-cash-alloc', section: 'business', label: 'Cash Allocation', emoji: '💰', href: '/clothing/reports/cash-allocation', show: and(isType('clothing'), cashAlloc) },
  { id: 'clo-orders', section: 'business', label: 'Orders', emoji: '📦', href: '/clothing/orders', show: and(isType('clothing'), orders) },
  { id: 'clo-products', section: 'business', label: 'Products', emoji: '👗', href: '/clothing/products', show: isType('clothing') },
  { id: 'clo-inventory', section: 'business', label: 'Inventory', emoji: '📦', href: '/clothing/inventory', show: isType('clothing'), keywords: 'stock' },
  { id: 'clo-bales', section: 'business', label: 'Bales Inventory', emoji: '📦', href: '/clothing/inventory?tab=bales', activePath: '/clothing/inventory?tab=bales', show: isType('clothing') },
  { id: 'clo-services', section: 'business', label: 'Services', emoji: '🔧', href: '/services/list', show: and(isType('clothing'), services) },
  ...wifiLinks('clothing'),
  { id: 'clo-pos-settings', section: 'business', label: 'POS Settings', emoji: '⚙️', href: '/clothing/settings/pos', show: and(isType('clothing'), posSettings) },
  { id: 'clo-customer-display', section: 'business', label: 'Customer Display', emoji: '📺', href: '/clothing/manage/customer-display', show: and(isType('clothing'), custDisplay), keywords: 'ads' },
  { id: 'clo-display-settings', section: 'business', label: 'Display Settings', emoji: '⚙️', href: '/business/settings/display', show: and(isType('clothing'), custDisplay), keywords: 'customer display' },

  // ── Hardware ──
  { id: 'hw-pos', section: 'business', label: 'POS System', emoji: '🔧', href: '/hardware/pos', show: isType('hardware'), keywords: 'till sell point of sale' },
  { id: 'hw-reports', section: 'business', label: 'Sales Reports', emoji: '📊', href: '/hardware/reports', show: and(isType('hardware'), salesReports), keywords: 'end of day eod' },
  { id: 'hw-cash-alloc', section: 'business', label: 'Cash Allocation', emoji: '💰', href: '/hardware/reports/cash-allocation', show: and(isType('hardware'), cashAlloc) },
  { id: 'hw-orders', section: 'business', label: 'Orders', emoji: '📦', href: '/hardware/orders', show: and(isType('hardware'), orders) },
  { id: 'hw-products', section: 'business', label: 'Products', emoji: '🛠️', href: '/hardware/products', show: isType('hardware') },
  { id: 'hw-inventory', section: 'business', label: 'Inventory', emoji: '📦', href: '/hardware/inventory', show: isType('hardware'), keywords: 'stock' },
  { id: 'hw-services', section: 'business', label: 'Services', emoji: '🔧', href: '/services/list', show: and(isType('hardware'), services) },
  ...wifiLinks('hardware'),
  { id: 'hw-pos-settings', section: 'business', label: 'POS Settings', emoji: '⚙️', href: '/hardware/settings/pos', show: and(isType('hardware'), posSettings) },

  // ── Vehicle service ──
  { id: 'vs-pos', section: 'business', label: 'POS System', emoji: '🚗', href: '/universal/pos', show: isType('vehicle_service'), keywords: 'till sell point of sale' },
  { id: 'vs-pos-settings', section: 'business', label: 'POS Settings', emoji: '⚙️', href: '/universal/pos/settings', show: and(isType('vehicle_service'), posSettings) },
  { id: 'vs-reports', section: 'business', label: 'Sales Reports', emoji: '📊', href: '/vehicle-service/reports', show: and(isType('vehicle_service'), salesReports) },
  { id: 'vs-jobs', section: 'business', label: 'Jobs', emoji: '🛠️', href: '/vehicle-service/jobs', show: isType('vehicle_service'), keywords: 'repair work' },
  { id: 'vs-customers', section: 'business', label: 'Customers', emoji: '🧑‍🤝‍🧑', href: '/vehicle-service/customers', show: isType('vehicle_service') },
  { id: 'vs-parts', section: 'business', label: 'Parts Inventory', emoji: '🧰', href: '/vehicle-service/parts', show: isType('vehicle_service'), keywords: 'stock' },
  { id: 'vs-contractors', section: 'business', label: 'Contractors', emoji: '🔧', href: '/vehicle-service/contractors', show: and(isType('vehicle_service'), c => anyOf(c, 'canManageEmployees')) },
  { id: 'vs-parts-requests', section: 'business', label: 'Parts Requests', emoji: '📦', href: '/vehicle-service/parts-requests', show: and(isType('vehicle_service'), c => anyOf(c, 'canManageInventory')) },
  { id: 'vs-labour-rates', section: 'business', label: 'Labour Rates', emoji: '💵', href: '/vehicle-service/labour-rates', show: and(isType('vehicle_service'), c => anyOf(c, 'canAccessFinancialData')) },
  // R710 only: vehicle_service has no ESP32 use
  { id: 'vs-r710-config', section: 'business', label: 'R710 Menu Config', emoji: '📶', href: '/vehicle-service/r710-tokens', show: and(isType('vehicle_service'), r710Config), keywords: 'wifi token menu' },
  { id: 'vs-r710-sales', section: 'business', label: 'R710 WiFi Sales', emoji: '💵', href: '/r710-portal/sales', show: and(isType('vehicle_service'), r710Sales), keywords: 'wifi token sell' },

  // ── Services ──
  { id: 'svc-pos', section: 'business', label: 'POS System', emoji: '💼', href: '/universal/pos', show: isType('services'), keywords: 'till sell point of sale' },
  { id: 'svc-pos-settings', section: 'business', label: 'POS Settings', emoji: '⚙️', href: '/universal/pos/settings', show: and(isType('services'), posSettings) },
  { id: 'svc-reports', section: 'business', label: 'Sales Reports', emoji: '📊', href: '/restaurant/reports', show: and(isType('services'), salesReports) },
  { id: 'svc-list', section: 'business', label: 'Services List', emoji: '📋', href: '/services/list', show: and(isType('services'), services) },
  { id: 'svc-categories', section: 'business', label: 'Categories', emoji: '📂', href: '/services/categories', show: and(isType('services'), services) },
  { id: 'svc-suppliers', section: 'business', label: 'Suppliers', emoji: '🤝', href: '/services/suppliers', show: and(isType('services'), services) },
  ...wifiLinks('services'),

  // ── Home / Household (MBM-408) ──
  { id: 'home-stock', section: 'business', label: 'Home Stock', emoji: '🏠', href: '/home', activePath: '/home$', show: isType('home'), keywords: 'household items medicine tools electronics where stored find' },
  { id: 'home-places', section: 'business', label: 'Places', emoji: '📍', href: '/home/places', show: isType('home'), keywords: 'where stored shelf box room labels' },
  { id: 'home-expiring', section: 'business', label: 'Expiring', emoji: '💊', href: '/home/expiring', show: isType('home'), keywords: 'medicine expiry expired' },
  { id: 'home-low', section: 'business', label: 'Low Stock', emoji: '📉', href: '/home/low-stock', show: isType('home'), keywords: 'running out' },
  { id: 'home-history', section: 'business', label: 'In & Out History', emoji: '📜', href: '/home/history', show: isType('home'), keywords: 'taken out used' },

  // ── Other business types (retail, consulting, construction, ...) ──
  { id: 'con-dashboard', section: 'business', label: 'Construction Dashboard', emoji: '🏗️', href: '/construction', activePath: '/construction$', show: isType('construction'), keywords: 'projects' },
  { id: 'other-dashboard', section: 'business', label: 'Dashboard', emoji: '📊', href: '/dashboard', show: c => !!c.type && !OWN_BLOCK_TYPES.includes(c.type) },
  { id: 'other-pos', section: 'business', label: 'POS System', emoji: '🧾', href: '/universal/pos', show: c => !!c.type && !OWN_BLOCK_TYPES.includes(c.type), keywords: 'till sell point of sale' },
  { id: 'other-pos-settings', section: 'business', label: 'POS Settings', emoji: '⚙️', href: '/universal/pos/settings', show: c => !!c.type && !OWN_BLOCK_TYPES.includes(c.type) && posSettings(c) },
  { id: 'con-suppliers', section: 'business', label: 'Construction Suppliers', emoji: '🤝', href: '/construction/suppliers', show: isType('construction') },
  { id: 'other-business-settings', section: 'business', label: 'Business Settings', emoji: '⚙️', href: '/business/manage', show: c => !!c.type && !OWN_BLOCK_TYPES.includes(c.type) },
  { id: 'other-coming-soon', section: 'business', label: '', emoji: '', href: '', show: c => !!c.type && !OWN_BLOCK_TYPES.includes(c.type), slot: 'comingSoon' },

  // ── Any business ──
  { id: 'coupons', section: 'business', label: 'Coupon Management', emoji: '🏷️', href: c => `/${c.type}/coupons`, show: c => !!c.business?.couponsEnabled && isType('clothing', 'grocery', 'restaurant')(c) && anyOf(c, 'canManageCoupons'), keywords: 'discount voucher' },
  { id: 'promos', section: 'business', label: 'Customer Promos', emoji: '🎁', href: c => `/universal/promos?businessId=${c.businessId}`, activePath: '/universal/promos', show: and(notHome, c => !!c.business?.promosEnabled && !!c.businessId && anyOf(c, 'canManageCoupons')), keywords: 'campaign promotion' },
  { id: 'custom-bulk', section: 'business', label: 'Custom Bulk Products', emoji: '📦', href: '/inventory/custom-bulk', show: and(notHome, c => anyOf(c, 'canManageInventory')) },
  { id: 'pricing-exceptions', section: 'business', label: 'Pricing & Value Exceptions', emoji: '⚠️', href: '/inventory/reports/pricing-exceptions', show: and(notHome, c => anyOf(c, 'canManageInventory', 'canAccessFinancialData')), keywords: 'missing cost price' },
  { id: 'inventory-value', section: 'business', label: 'Inventory Value', emoji: '💰', href: '/inventory/reports/inventory-value', show: and(notHome, c => anyOf(c, 'canManageInventory', 'canAccessFinancialData')), keywords: 'stock worth' },
  { id: 'product-performance', section: 'business', label: 'Product Performance', emoji: '📈', href: '/inventory/reports/performance', show: and(notHome, c => anyOf(c, 'canManageInventory', 'canAccessFinancialData')), keywords: 'best sellers' },
  { id: 'poor-performers', section: 'business', label: 'Poor-Performing Stock', emoji: '📉', href: '/inventory/reports/poor-performers', show: and(notHome, c => anyOf(c, 'canManageInventory', 'canAccessFinancialData')), keywords: 'slow moving' },
  { id: 'expiry', section: 'business', label: 'Expiry Management', emoji: '🗓️', href: '/expiry', show: and(notHome, c => anyOf(c, 'canViewStockAlerts', 'canManageExpiryActions')), keywords: 'expired expiring' },
  { id: 'eod-submit', section: 'business', label: 'Submit EOD Report', emoji: '📤', href: '/eod/submit', show: and(notHome, c => eodRequired(c) && (c.business?.role === 'salesperson' || (c.business?.role === 'grocery-associate' && c.type === 'grocery'))), keywords: 'end of day' },
  { id: 'eod-history', section: 'business', label: 'My EOD History', emoji: '📋', href: '/eod/history', show: and(notHome, c => eodRequired(c) && (c.business?.role === 'salesperson' || (c.business?.role === 'grocery-associate' && c.type === 'grocery'))), keywords: 'end of day' },
  { id: 'eod-manager', section: 'business', label: 'Staff EOD Status', emoji: '📋', href: '/eod/manager', show: and(notHome, c => anyOf(c, 'canCloseBooks') && eodRequired(c)), keywords: 'end of day salesperson' },
  { id: 'eod-discrepancy', section: 'business', label: 'EOD Discrepancy', emoji: '📊', href: '/reports/eod-discrepancy', show: and(notHome, c => anyOf(c, 'canCloseBooks', 'canAccessFinancialData') && eodRequired(c)), keywords: 'end of day' },
  { id: 'sp-shortfall', section: 'business', label: 'SP Shortfall', emoji: '📉', href: '/reports/salesperson-shortfall', show: and(notHome, c => anyOf(c, 'canCloseBooks', 'canAccessFinancialData') && eodRequired(c)), keywords: 'salesperson short' },
  { id: 'petty-cash', section: 'business', label: 'Petty Cash', emoji: '💵', href: '/petty-cash', show: c => c.flags.pettyCashApprove || c.flags.pettyCashRequest, badge: 'pettyCash' },
  { id: 'chicken-run', section: 'business', label: 'Chicken Run', emoji: '🐔', href: '/chicken-run', activePath: '/chicken-run$', show: c => c.can('canManageChickenRun'), keywords: 'poultry broilers' },
  { id: 'chicken-run-dashboard', section: 'business', label: 'Dashboard', emoji: '📊', href: '/chicken-run', activePath: '/chicken-run$', level: 1, onlyUnder: '/chicken-run', show: c => c.can('canManageChickenRun') },
  { id: 'chicken-run-new-batch', section: 'business', label: 'New Batch', emoji: '➕', href: '/chicken-run/batches/new', level: 1, onlyUnder: '/chicken-run', show: c => c.can('canManageChickenRun') },
  { id: 'chicken-run-inventory', section: 'business', label: 'Inventory', emoji: '🧊', href: '/chicken-run/inventory', level: 1, onlyUnder: '/chicken-run', show: c => c.can('canManageChickenRun') },
  { id: 'chicken-run-reports', section: 'business', label: 'Reports', emoji: '📈', href: '/chicken-run/reports', level: 1, onlyUnder: '/chicken-run', show: c => c.can('canManageChickenRun') },
  { id: 'chicken-run-costs', section: 'business', label: 'Costs', emoji: '💰', href: '/chicken-run/costs', level: 1, onlyUnder: '/chicken-run', show: c => c.can('canManageChickenRun') },
  { id: 'chicken-run-settings', section: 'business', label: 'Settings', emoji: '⚙️', href: '/chicken-run/settings', level: 1, onlyUnder: '/chicken-run', show: c => c.can('canManageChickenRun') },

  // ── Always shown under the business (not folded) ──
  { id: 'assets', section: 'businessAlways', label: 'Assets', emoji: '🏷️', href: '/assets', show: c => anyOf(c, 'canManageAssets'), keywords: 'equipment' },
  { id: 'policies', section: 'businessAlways', label: 'Policies', emoji: '📋', href: '/policies', show: c => anyOf(c, 'canManagePolicies') },

  // ── Finance & Operations ──
  { id: 'personal', section: 'financeOps', label: 'Business and Personal Finances', emoji: '💰', href: '/personal', spinner: true, show: c => c.can('canAccessPersonalFinance'), keywords: 'personal finance expenses' },
  {
    id: 'fleet', section: 'financeOps', label: 'Fleet Management', emoji: '🚗', activePath: '/vehicles', spinner: true,
    // drivers go to the driver portal, everyone else to vehicles
    href: c => (c.canUser('canLogDriverTrips') && c.canUser('canLogDriverMaintenance') && !c.canUser('canAccessPersonalFinance') && !c.admin ? '/driver' : '/vehicles'),
    show: c => c.can('canAccessVehicles') || c.can('canLogDriverTrips') || c.can('canLogDriverMaintenance'), keywords: 'vehicles trips driver',
  },
  { id: 'contractor-management', section: 'financeOps', label: 'Contractor Management', emoji: '👷', href: '/contractors', spinner: true, show: c => c.can('canManagePersonalContractors') },
  { id: 'warehouse', section: 'financeOps', label: 'Warehouse', emoji: '🏭', href: '/warehouse', show: c => anyOf(c, 'canAccessWarehouse') },
  { id: 'payroll', section: 'financeOps', label: 'Payroll', emoji: '💵', href: '/payroll', activePath: '/payroll$', show: c => anyOf(c, 'canAccessPayroll'), keywords: 'salaries wages' },
  { id: 'payroll-account', section: 'financeOps', label: 'Payroll Account', emoji: '💰', href: '/payroll/account', activePath: '/payroll/account$', show: c => anyOf(c, 'canAccessPayrollAccount'), keywords: 'salaries wages' },
  { id: 'payroll-deposits', section: 'financeOps', label: 'Deposits', emoji: '💸', href: '/payroll/account/deposits', level: 1, onlyUnder: '/payroll/account', show: c => anyOf(c, 'canAccessPayrollAccount') && anyOf(c, 'canMakePayrollDeposits'), keywords: 'payroll' },
  { id: 'payroll-batch-payments', section: 'financeOps', label: 'Batch Payments', emoji: '💳', href: '/payroll/account/payments', activePath: '/payroll/account/payments$', level: 1, onlyUnder: '/payroll/account', show: c => anyOf(c, 'canAccessPayrollAccount') && anyOf(c, 'canMakePayrollPayments'), keywords: 'payroll salaries' },
  { id: 'payroll-advance', section: 'financeOps', label: 'Salary Advance', emoji: '⚡', href: '/payroll/account/payments/advance', level: 1, onlyUnder: '/payroll/account', show: c => anyOf(c, 'canAccessPayrollAccount') && anyOf(c, 'canMakePayrollPayments'), keywords: 'payroll loan' },
  { id: 'payroll-history', section: 'financeOps', label: 'Payment History', emoji: '📜', href: '/payroll/account/payments/history', level: 1, onlyUnder: '/payroll/account', show: c => anyOf(c, 'canAccessPayrollAccount') && anyOf(c, 'canViewPayrollHistory'), keywords: 'payroll' },
  { id: 'tax-tables', section: 'financeOps', label: 'Tax Tables', emoji: '📊', href: '/payroll/tax-tables', show: c => anyOf(c, 'canAccessPayroll'), keywords: 'paye payroll' },
  { id: 'expense-accounts', section: 'financeOps', label: 'Expense Accounts', emoji: '💳', href: '/expense-accounts', activePath: '/expense-accounts$', show: expenseReports, badge: 'paymentRequests', keywords: 'expenses' },
  { id: 'ea-new', section: 'financeOps', label: 'Create Account', emoji: '➕', href: '/expense-accounts/new', level: 1, show: c => expenseReports(c) && c.can('canCreateExpenseAccount'), keywords: 'expense account new' },
  { id: 'ea-lenders', section: 'financeOps', label: 'Lenders', emoji: '🏦', href: '/expense-accounts/lenders', level: 1, show: expenseReports, keywords: 'loans lending' },
  { id: 'ea-auto-deposits', section: 'financeOps', label: 'EOD Auto-Deposits', emoji: '💳', href: '/expense-accounts/auto-deposits', level: 1, show: c => expenseReports(c) && anyOf(c, 'canAccessExpenseAccount'), keywords: 'end of day' },
  { id: 'ea-payment-batches', section: 'financeOps', label: 'Payment Batches', emoji: '📋', href: '/expense-accounts/payment-batches', level: 1, show: c => expenseReports(c) && anyOf(c, 'canSubmitPaymentBatch'), badge: 'paymentBatches' },
  { id: 'cash-bucket', section: 'financeOps', label: 'Cash Bucket', emoji: '🪣', href: '/cash-bucket', activePath: '/cash-bucket$', level: 1, show: c => expenseReports(c) && anyOf(c, 'canSubmitPaymentBatch') },
  { id: 'cash-bucket-report', section: 'financeOps', label: 'Cash Bucket Report', emoji: '📊', href: '/cash-bucket/report', level: 1, show: c => expenseReports(c) && anyOf(c, 'canViewCashBucketReport') },
  { id: 'ea-reports', section: 'financeOps', label: 'Reports Hub', emoji: '📊', href: '/expense-accounts/reports', activePath: '/expense-accounts/reports$', level: 1, show: expenseReports, keywords: 'expense reports' },
  { id: 'ea-r-overview', section: 'financeOps', label: 'Accounts Overview', emoji: '🏦', href: '/expense-accounts/reports/accounts-overview', level: 2, show: expenseReports },
  { id: 'ea-r-loans', section: 'financeOps', label: 'Loan Portfolio', emoji: '💼', href: '/expense-accounts/reports/loans', level: 2, show: expenseReports, keywords: 'loans borrowing' },
  { id: 'ea-r-lending', section: 'financeOps', label: 'Lending Portfolio', emoji: '🤝', href: '/expense-accounts/reports/lending', level: 2, show: expenseReports, keywords: 'loans lent' },
  { id: 'ea-r-categories', section: 'financeOps', label: 'Category Analysis', emoji: '🏷️', href: '/expense-accounts/reports/categories', level: 2, show: expenseReports },
  { id: 'ea-r-payees', section: 'financeOps', label: 'Payee Analysis', emoji: '👥', href: '/expense-accounts/reports/payees', level: 2, show: expenseReports },
  { id: 'ea-r-trends', section: 'financeOps', label: 'Monthly Trends', emoji: '📈', href: '/expense-accounts/reports/trends', level: 2, show: expenseReports },
  { id: 'ea-r-transfers', section: 'financeOps', label: 'Transfer Report', emoji: '🔄', href: '/expense-accounts/reports/transfers', level: 2, show: expenseReports },
  { id: 'ea-r-payee-history', section: 'financeOps', label: 'Payee History', emoji: '🧾', href: '/expense-accounts/reports/payee-history', level: 2, show: expenseReports },
  { id: 'ea-r-payee-insights', section: 'financeOps', label: 'Payee Insights', emoji: '📊', href: '/expense-accounts/reports/payee-insights', level: 2, show: expenseReports },
  { id: 'ea-transfer', section: 'financeOps', label: 'Transfer Funds', emoji: '🔄', href: '/expense-accounts/transfer', level: 1, show: c => expenseReports(c) && c.flags.transferrableAccounts, keywords: 'move money' },
  { id: 'business-accounts', section: 'financeOps', label: 'Business Accounts', emoji: '🏦', href: '/business-accounts', show: c => anyOf(c, 'canAccessFinancialData'), keywords: 'balance' },
  {
    id: 'supplier-payments', section: 'financeOps', label: 'Supplier Payments', emoji: '🧾', activePath: '/supplier-payments',
    href: c => (c.can('canViewSupplierPaymentQueue') ? '/supplier-payments' : '/supplier-payments/my-requests'),
    show: c => c.can('canViewSupplierPaymentQueue') || c.can('canSubmitSupplierPaymentRequests'), badge: 'supplierPayments',
  },
  { id: 'sp-queue', section: 'financeOps', label: 'Approval Queue', emoji: '📋', href: '/supplier-payments', activePath: '/supplier-payments$', level: 1, show: c => c.can('canViewSupplierPaymentQueue'), keywords: 'supplier payments approve' },
  { id: 'sp-reports', section: 'financeOps', label: 'Reports', emoji: '📊', href: '/supplier-payments/reports', level: 1, show: c => (c.can('canViewSupplierPaymentQueue') || c.can('canSubmitSupplierPaymentRequests')) && c.can('canViewSupplierPaymentReports'), keywords: 'supplier payments' },
  { id: 'sp-request', section: 'financeOps', label: 'Submit Request', emoji: '➕', href: '/supplier-payments/request', level: 1, show: c => c.can('canSubmitSupplierPaymentRequests'), keywords: 'supplier payment request' },
  { id: 'sp-my-requests', section: 'financeOps', label: 'My Requests', emoji: '📄', href: '/supplier-payments/my-requests', level: 1, show: c => c.can('canSubmitSupplierPaymentRequests'), keywords: 'supplier payment' },
  { id: 'granted-accounts', section: 'financeOps', label: '', emoji: '', href: '', show: c => c.can('canAccessExpenseAccount') && c.flags.grantedAccounts > 0, slot: 'grantedAccounts' },
  { id: 'payees', section: 'financeOps', label: 'Payee Management', emoji: '👥', href: '/payees', show: c => c.can('canViewPayees'), keywords: 'individuals people' },
  { id: 'loans', section: 'financeOps', label: 'Loan Repayments', emoji: '🏦', href: '/loans', show: c => c.can('canAccessPersonalFinance') || c.can('canManageBusinessLoans'), keywords: 'loans repay' },
  { id: 'esp32-portal', section: 'financeOps', label: 'ESP32 WiFi Portal', emoji: '📡', href: '/wifi-portal', activePath: '/wifi-portal$', show: c => anyOf(c, 'canSetupPortalIntegration'), keywords: 'wifi tokens' },
  { id: 'r710-portal', section: 'financeOps', label: 'R710 WiFi Portal', emoji: '📶', href: '/r710-portal', activePath: '/r710-portal$', show: c => anyOf(c, 'canSetupPortalIntegration'), keywords: 'wifi tokens' },
  { id: 'workstation-agents', section: 'financeOps', label: 'Workstation Agents', emoji: '🔌', href: '/admin/workstation-agents', show: c => c.admin || c.owner, keywords: 'scale printer relay pair' },
  { id: 'farm-control', section: 'financeOps', label: 'Farm Cameras', emoji: '📷', href: '/admin/farm-control', show: c => c.canUser('canManageFarmControl'), keywords: 'cameras farm control' },
  { id: 'network-printers', section: 'financeOps', label: 'Printer Connection Mode', emoji: '🖨️', href: '/admin/network-printers', show: c => c.admin, keywords: 'printers' },
  { id: 'reports', section: 'financeOps', label: 'Reports', emoji: '📈', href: '/reports', activePath: '/reports$', show: c => c.can('canManageBusinessUsers') || c.can('canAccessFinancialData') },
  { id: 'hr-reports', section: 'financeOps', label: 'HR Reports', emoji: '📊', href: '/admin/reports', activePath: '/admin/reports$', show: c => c.can('canManageEmployees') || c.can('canEditEmployees'), keywords: 'employees' },
  { id: 'cash-alloc-summary', section: 'financeOps', label: 'Cash Allocation', emoji: '💰', href: '/admin/reports/cash-allocation-summary', show: c => anyOf(c, 'canManageAllBusinesses', 'canViewExpenseReports'), badge: 'cashAlloc', keywords: 'summary' },
  { id: 'invoices', section: 'financeOpsAlways', label: 'Invoices & Quotes', emoji: '📄', href: '/admin/invoices', show: c => anyOf(c, 'canManageBusinessSettings', 'canManageAllBusinesses', 'canAccessFinancialData', 'canManageEmployees'), keywords: 'quotations' },

  // ── Tools ──
  { id: 'receipts', section: 'tools', label: 'Receipt History', emoji: '🧾', href: c => `/universal/receipts${c.businessId ? `?businessId=${c.businessId}` : ''}`, activePath: '/universal/receipts', show: always, keywords: 'reprint receipts' },
  { id: 'cameras', section: 'tools', label: 'My Cameras', emoji: '📹', href: '/cameras', show: c => c.flags.farmCameras },
  { id: 'business-categories', section: 'tools', label: 'Business Categories', emoji: '📁', href: '/business/categories', show: c => ['canCreateBusinessCategories', 'canEditBusinessCategories', 'canDeleteBusinessCategories'].some(p => c.can(p)) },
  { id: 'inventory-categories', section: 'tools', label: 'Inventory Categories', emoji: '📦', href: '/business/inventory-categories', show: c => ['canCreateInventoryCategories', 'canEditInventoryCategories', 'canDeleteInventoryCategories'].some(p => c.can(p)) },
  { id: 'barcodes', section: 'tools', label: 'Barcode Management', emoji: '🏷️', href: c => `/universal/barcode-management${c.businessId ? `?businessId=${c.businessId}` : ''}`, activePath: '/universal/barcode-management', show: c => anyOf(c, 'canViewBarcodeTemplates', 'canManageBarcodeTemplates') || c.canUser('canViewBarcodeTemplates') || c.canUser('canManageBarcodeTemplates'), keywords: 'labels print' },
  { id: 'image-gallery', section: 'tools', label: 'Image Gallery', emoji: '🖼️', href: '/universal/image-gallery', show: c => !!c.type && GALLERY_ENABLED_BUSINESS_TYPES.includes(c.type) && (c.admin || !!c.businessId), keywords: 'photos pictures' },
  { id: 'suppliers', section: 'tools', label: 'Suppliers', emoji: '🚚', href: '/business/suppliers', show: c => ['canViewSuppliers', 'canCreateSuppliers', 'canEditSuppliers'].some(p => c.can(p)) },
  { id: 'individuals', section: 'tools', label: 'Individuals', emoji: '🧑', href: '/payees', show: c => anyOf(c, 'canViewPayees', 'canCreatePayees', 'canEditPayees'), keywords: 'payees people' },
  { id: 'contractors', section: 'tools', label: 'Contractors', emoji: '👷', href: '/contractors', show: c => anyOf(c, 'canManagePersonalContractors') || c.canUser('canManagePersonalContractors') },
  { id: 'locations', section: 'tools', label: 'Locations', emoji: '📍', href: '/business/locations', show: c => ['canViewLocations', 'canCreateLocations', 'canEditLocations'].some(p => c.can(p)) },
  { id: 'customers', section: 'tools', label: 'Customer Management', emoji: '👥', href: '/customers', activePath: '/customers$', show: c => c.can('canAccessCustomers') || c.can('canManageCustomers'), keywords: 'loyalty' },
  { id: 'customer-reports', section: 'tools', label: 'Customer Reports', emoji: '📊', href: '/customers/reports', show: c => c.can('canAccessCustomers') || c.can('canManageCustomers') },
  { id: 'customer-requests', section: 'tools', label: 'Customer Requests', emoji: '🙋', href: '/customer-requests', show: c => !!c.businessId, keywords: 'wish list items asked for out of stock demand' }, // MBM-405
  { id: 'wifi-token-purchases', section: 'tools', label: 'WiFi Tokens With Purchases', emoji: '📶', href: '/wifi-token-purchases', show: c => !!c.businessId && anyOf(c, 'canViewWifiReports') && (c.flags.r710 || c.flags.esp32), keywords: 'wifi token complimentary free purchase order report access point r710 esp32' }, // MBM-406
  { id: 'laybys', section: 'tools', label: 'Layby Management', emoji: '🛍️', href: '/business/laybys', show: c => c.can('canManageLaybys'), keywords: 'lay-by layaway' },
  { id: 'projects', section: 'tools', label: 'Project Management', emoji: '📋', href: '/projects', show: c => anyOf(c, 'canViewProjects', 'canAccessPersonalFinance') },
  { id: 'team-chat', section: 'tools', label: 'Team Chat', emoji: '💬', href: '', action: 'teamChat', show: always, keywords: 'messages' },

  // ── Employee Management ──
  { id: 'employees', section: 'employee', label: 'Employees', emoji: '👤', href: '/employees', activePath: '/employees$', show: c => c.can('canManageEmployees') || c.can('canEditEmployees') || c.can('canManageBusinessUsers'), keywords: 'staff' },
  { id: 'job-titles', section: 'employee', label: 'Job Titles', emoji: '💼', href: '/admin/job-titles', show: c => c.can('canManageJobTitles') },
  { id: 'hierarchy', section: 'employee', label: 'Hierarchy', emoji: '🌳', href: '/admin/hierarchy', show: c => c.can('canEditEmployees'), keywords: 'org chart reports to' },
  { id: 'benefits', section: 'employee', label: 'Benefits & Compensation', emoji: '💰', href: '/admin/benefits', show: c => c.can('canManageBenefitTypes') || c.can('canManageCompensationTypes') },
  { id: 'disciplinary', section: 'employee', label: 'Disciplinary Actions', emoji: '⚠️', href: '/admin/disciplinary', show: c => c.can('canManageDisciplinaryActions') },
  { id: 'clock-in', section: 'employee', label: 'Clock-In Management', emoji: '🕐', href: '/employees/clock-in', show: c => c.can('canManageEmployees') || c.can('canEditEmployees'), keywords: 'attendance time' },
  { id: 'absences', section: 'employee', label: 'Absences', emoji: '📋', href: '/employees/absences', show: c => c.can('canManageEmployees') || c.can('canEditEmployees'), keywords: 'leave sick' },
  { id: 'per-diem', section: 'employee', label: 'Per Diem', emoji: '🗂️', href: '/employees/per-diem', show: c => anyOf(c, 'canAccessPerDiem', 'canAccessPayroll'), keywords: 'allowance travel' },

  // ── Administration ──
  { id: 'system-admin', section: 'admin', label: 'System Administration', emoji: '🛠️', href: '/admin', activePath: '/admin$', show: c => c.admin },
  { id: 'sales-balance-correction', section: 'admin', label: 'Sales Balance Correction', emoji: '🧮', href: '/admin/sales-balance-correction', show: c => c.admin, keywords: 'drawer payments expenses business account fix' }, // MBM-404
  { id: 'petty-cash-permissions', section: 'admin', label: 'Petty Cash Permissions', emoji: '💵', href: '/admin/petty-cash-permissions', show: c => c.admin },
  { id: 'reverse-payments', section: 'admin', label: 'Reverse Payments', emoji: '↩️', href: '/admin/reverse-payments', show: c => anyOf(c, 'canReversePaymentsToPettyCash'), keywords: 'undo refund petty cash' },
  {
    id: 'connected-clients', section: 'admin', label: 'Connected Clients', emoji: '📡', activePath: '/admin/connected-clients',
    href: c => (c.pathname.startsWith('/r710-portal') ? '/admin/connected-clients?system=R710' : c.pathname.startsWith('/wifi-portal') ? '/admin/connected-clients?system=ESP32' : '/admin/connected-clients'),
    show: c => anyOf(c, 'canManageWifiPortal'), keywords: 'wifi devices',
  },
  { id: 'global-finance', section: 'admin', label: 'Global Finance', emoji: '💰', href: '/admin/personal-finance', show: c => c.admin },
  { id: 'global-contractors', section: 'admin', label: 'Global Contractors', emoji: '👷', href: '/admin/contractors', show: c => c.admin },
  { id: 'policy-templates', section: 'admin', label: 'Policy Templates', emoji: '📋', href: '/admin/policy-templates', show: c => c.admin },
  { id: 'user-sessions', section: 'admin', label: 'Signed-in Users', emoji: '🔐', href: '/admin/user-sessions', show: c => c.canManageSessions, keywords: 'sessions sign out suspend' },
  { id: 'users', section: 'admin', label: 'User Management', emoji: '👥', href: '/admin/users', show: c => c.can('canManageBusinessUsers'), keywords: 'accounts logins permissions' },
  { id: 'system-settings', section: 'admin', label: 'System Settings', emoji: '⚙️', href: '/admin/settings', show: c => c.can('canManageBusinessSettings') },
  { id: 'business-management', section: 'admin', label: 'Business Management', emoji: '🏢', href: '/business/manage', activePath: '/business/manage$', show: c => c.can('canManageBusinessUsers') },
  { id: 'business-loans', section: 'admin', label: 'Business Loans', emoji: '💰', href: '/business/manage/loans', show: c => c.can('canAccessFinancialData'), keywords: 'loans lending' },
  { id: 'allocation-backlog', section: 'admin', label: 'Allocation Backlog', emoji: '⏳', href: '/business/manage/allocation-backlog', show: c => c.can('canAccessFinancialData') },
  { id: 'admin-loans', section: 'admin', label: 'Loan Repayments', emoji: '🏦', href: '/admin/loans', show: c => c.can('canManageBusinessLoans'), badge: 'loanLocks', keywords: 'loans repay lock' },
  { id: 'umbrella-business', section: 'admin', label: 'Umbrella Business', emoji: '🏢', href: '/admin/umbrella-business', show: c => c.can('canManageBusinessSettings') },
]

export const SECTION_TITLES: Record<NavSectionId, string> = {
  business: 'This business', businessAlways: 'This business', financeOps: 'Finance & Operations',
  financeOpsAlways: 'Finance & Operations', tools: 'Tools', employee: 'Employee Management', admin: 'Administration',
}

export const navHref = (item: NavItem, c: NavCtx) => (typeof item.href === 'function' ? item.href(c) : item.href)

/** MBM-384: hidden when the organization isn't licensed for the page (actions without a page stay) */
export const licensedItem = (item: NavItem, c: NavCtx) => {
  const href = navHref(item, c)
  return !href || !href.startsWith('/') || c.licensed(href)
}

/** The items a section shows for this user and business (folding and onlyUnder aside) */
export function visibleItems(c: NavCtx, section?: NavSectionId): NavItem[] {
  const sections = new Map(NAV_SECTIONS.map(s => [s.id, s]))
  return NAV_ITEMS.filter(i => (!section || i.section === section) && sections.get(i.section)!.show(c) && i.show(c) && licensedItem(i, c))
}

/** Is the menu link for this item the page we're on? */
export function isActive(item: NavItem, c: NavCtx, search: string): boolean {
  const p = item.activePath ?? navHref(item, c).split('?')[0]
  if (!p) return false
  if (p.includes('?')) return `${c.pathname}${search}` === p
  if (p.endsWith('$')) return c.pathname === p.slice(0, -1)
  return c.pathname === p || c.pathname.startsWith(p + '/')
}
