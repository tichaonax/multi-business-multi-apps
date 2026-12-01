import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { hasPermission } from '@/lib/permission-utils'
import { nanoid } from 'nanoid'
import { generatePayrollExcel } from '@/lib/payroll/excel-generator'
import { getWorkingDaysInMonth } from '@/lib/payroll/helpers'
import { loadBrackets, loadTaxConstants, calculatePaye, calculateAidsLevy, calculateNssa } from '@/lib/payroll/paye-calc'
import { writeFile, mkdir, unlink } from 'fs/promises'
import path from 'path'
import { getServerUser } from '@/lib/get-server-user'
import { findStoredFile, payrollExportsDir } from '@/lib/org-files'

export async function POST(req: NextRequest) {
  try {
    const user = await getServerUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!hasPermission(user, 'canExportPayroll')) return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 })

  const data = await req.json()
  const { payrollPeriodId, includeDiagnostics } = data
    if (!payrollPeriodId) return NextResponse.json({ error: 'Missing payrollPeriodId' }, { status: 400 })

    // Find most recent export record for this period
    const existing = await prisma.payrollExports.findFirst({ where: { payrollPeriodId }, orderBy: { exportedAt: 'desc' } })
    if (!existing) return NextResponse.json({ error: 'No existing export found for this period' }, { status: 404 })

    // Load the period and entries similarly to the original export flow
    const period = await prisma.payrollPeriods.findUnique({
      where: { id: payrollPeriodId },
      include: {
        businesses: { select: { name: true, isUmbrellaBusiness: true, umbrellaBusinessName: true } },
        payroll_entries: {
          include: {
            payroll_entry_benefits: { include: { benefit_types: { select: { id: true, name: true } } } },
            employees: { select: { id: true, employeeNumber: true, firstName: true, lastName: true, fullName: true, nationalId: true, dateOfBirth: true, hireDate: true, terminationDate: true, job_titles: { select: { title: true } }, primaryBusinessId: true } }
          }
        }
      }
    })
    if (!period) return NextResponse.json({ error: 'Payroll period not found' }, { status: 404 })

    if (period.status !== 'exported') {
      // allow regeneration only for exported periods
      return NextResponse.json({ error: 'Can only regenerate exports for periods with status exported' }, { status: 400 })
    }

    // Add employee alias for backwards compatibility (employees -> employee)
    if (period.payroll_entries) {
      period.payroll_entries = period.payroll_entries.map((entry: any) => ({
        ...entry,
        employee: entry.employees // Alias for UI compatibility
      }))
    }

    // Build enriched entries (reuse computeTotalsForEntry via helper route to keep parity)
    const enrichedEntries: any[] = []

    // Load latest contracts for employees in this period so we can use contract.jobTitle/pdfGenerationData.jobTitle
    const employeeIds = Array.from(new Set((period.payroll_entries || []).map((e: any) => e.employeeId).filter(Boolean)))
    let latestContractByEmployee: Record<string, any> = {}
    if (employeeIds.length > 0) {
      // pdfGenerationData is a JSON scalar field; select scalar fields and related jobTitles
      const contracts = await prisma.employeeContracts.findMany({
        where: { employeeId: { in: employeeIds } },
        orderBy: { startDate: 'desc' },
        select: { id: true, employeeId: true, pdfGenerationData: true, startDate: true, endDate: true, job_titles: { select: { title: true } } }
      })
      for (const c of contracts) {
        if (!latestContractByEmployee[c.employeeId]) latestContractByEmployee[c.employeeId] = c
      }
    }

    // Pre-load tax brackets and constants once (same as original export route)
    const [monthlyBrackets, taxConstants] = await Promise.all([
      loadBrackets(period.year, 'MONTHLY'),
      loadTaxConstants(period.year),
    ])

    // Fetch per diem for this period, grouped by employee
    const perDiemRows = await prisma.perDiemEntries.groupBy({
      by: ['employeeId'],
      where: {
        payrollYear: period.year,
        payrollMonth: period.month,
        approvalStatus: { in: ['approved', 'pending'] },
        ...(employeeIds.length > 0 ? { employeeId: { in: employeeIds as string[] } } : {}),
      },
      _sum: { amount: true }
    })
    const perDiemByEmployee: Record<string, number> = {}
    for (const row of perDiemRows) {
      if (row.employeeId) perDiemByEmployee[row.employeeId] = Number(row._sum.amount ?? 0)
    }

    for (const entry of period.payroll_entries) {
      // attach the employee's latest contract if available
      const contract = entry.employeeId ? latestContractByEmployee[entry.employeeId] : null
      // Resolve date fields: prefer stored value on entry, fall back to live employee record
      const employeeTermDate = (entry as any).employees?.terminationDate ?? null
      const resolvedTermDate = (entry as any).terminationDate ?? employeeTermDate ?? null
      const resolvedHireDate = (entry as any).hireDate ?? (entry as any).employees?.hireDate ?? null

      // Skip employees whose termination date is before this payroll period — they have no earnings here
      if (resolvedTermDate && new Date(resolvedTermDate) < new Date(period.year, period.month - 1, 1)) continue
      const resolvedDob = (entry as any).dateOfBirth ?? (entry as any).employees?.dateOfBirth ?? null
      let totals: any = { combined: [], benefitsTotal: 0, grossPay: entry.grossPay || 0, netPay: entry.netPay || 0 }
      try {
        const { computeTotalsForEntry } = await import('@/lib/payroll/helpers')
        totals = await computeTotalsForEntry(entry.id)
      } catch (e) {
        // fallback to sensible defaults if helper import fails
        totals = { combined: [], benefitsTotal: 0, grossPay: entry.grossPay || 0, netPay: entry.netPay || 0, totalDeductions: entry.totalDeductions || 0 }
      }

      // Normalize deductions/adjustments like the period API so exports match the preview
      const advances = Number(entry.advanceDeductions || 0)
      const loans = Number(entry.loanDeductions || 0)
      const misc = Number(entry.miscDeductions || 0)
      const adjustmentsAsDeductions = Number(totals.adjustmentsAsDeductions || 0)
      const derivedTotalDeductions = advances + loans + misc + adjustmentsAsDeductions
      const serverTotalDeductionsVal = (entry.totalDeductions !== undefined && entry.totalDeductions !== null) ? Number(entry.totalDeductions) : null
      // Always prefer derived value when it differs from server (matches preview logic in period detail route)
      const totalDeductions = serverTotalDeductionsVal !== derivedTotalDeductions ? derivedTotalDeductions : (serverTotalDeductionsVal ?? derivedTotalDeductions)

    const additionsTotal = Number(totals.additionsTotal || 0)
    const absenceDeduction = Number(totals.absenceDeduction || 0)

  const grossFromTotals = Number(totals.grossPay ?? Number(entry.grossPay || 0))
  // Pass raw gross (pre-absence) to generator; Net = Gross (doesn't subtract deductions)
  const grossRaw = grossFromTotals
  const netComputed = grossRaw

      // Calculate statutory deductions the same way as the original export route
      const contractualBasicSalary = Number(
        contract?.pdfGenerationData?.basicSalary ?? contract?.baseSalary ?? Number(entry.baseSalary || 0)
      )
      const perDiemForEntry = entry.employeeId ? (perDiemByEmployee[entry.employeeId] || 0) : 0
      // PAYE is on taxable gross only (per diem is non-taxable)
      // Use ZIMRA override values when present; fall back to system calculation otherwise
      const calcPaye = calculatePaye(grossFromTotals, monthlyBrackets)
      const payeAmt      = (entry as any).zimraPaye      != null ? Number((entry as any).zimraPaye)      : calcPaye
      const nssaEmployeeAmt = (entry as any).zimraNssa   != null ? Number((entry as any).zimraNssa)      : calculateNssa(contractualBasicSalary, taxConstants.nssaEmployeeRate)
      const aidsLevyAmt  = (entry as any).zimraAidsLevy  != null ? Number((entry as any).zimraAidsLevy)  : calculateAidsLevy(payeAmt, taxConstants.aidsLevyRate)
      const nssaEmployerAmt = calculateNssa(contractualBasicSalary, taxConstants.nssaEmployerRate)

      enrichedEntries.push({
        ...entry,
        payrollEntryBenefits: entry.payroll_entry_benefits || [],
        mergedBenefits: totals.combined || [],
        totalBenefitsAmount: Number(totals.benefitsTotal || 0),
        grossPay: grossRaw + perDiemForEntry,
        // expose adjustments and derived deduction fields so excelRows picks them up
        adjustmentsTotal: additionsTotal,
        adjustmentsAsDeductions: adjustmentsAsDeductions,
        totalDeductions: totalDeductions,
        absenceDeduction: absenceDeduction,
        // Ensure netPay matches gross for exported file (third-party will apply deductions)
        netPay: Number(totals.netPay ?? netComputed),
        // attach resolved contract and employee objects for generator to use
        contract: contract || null,
        employee: entry.employee || null,
        perDiem: perDiemForEntry,
        // Date fields with live employee fallback
        terminationDate: resolvedTermDate,
        hireDate: resolvedHireDate,
        dateOfBirth: resolvedDob,
        employeeTerminationDate: resolvedTermDate,
        employeeHireDate: resolvedHireDate,
        employeeDateOfBirth: resolvedDob,
        // Statutory deductions — same calculation as original export
        contractualBasicSalary,
        standardOvertimePay: Number(totals.standardOvertimePay || 0),
        doubleOvertimePay: Number(totals.doubleOvertimePay || 0),
        payeAmount: payeAmt,
        aidsLevy: aidsLevyAmt,
        nssaEmployee: nssaEmployeeAmt,
        nssaEmployer: nssaEmployerAmt,
        cashInLieu: Number((entry as any).cashInLieu || 0),
      })
    }

    // Ensure enriched entries include derived presentational fields so the generator
    // sees the same workDays, cumulative counts and primaryBusiness shortName as
    // the period API. This prevents missing days/company/job titles in exports.
    try {
      const employeePrimaryBusinessIds = Array.from(new Set(enrichedEntries.map((e: any) => (e.employee?.primaryBusinessId) || (e.primaryBusiness?.id) || null).filter(Boolean))) as string[]
      const empBusinesses = employeePrimaryBusinessIds.length > 0 ? await prisma.businesses.findMany({ where: { id: { in: employeePrimaryBusinessIds } }, select: { id: true, name: true, type: true } }) : []
      const empBusinessById: Record<string, any> = {}
      for (const b of empBusinesses) empBusinessById[b.id] = b

      const computeShortName = (name?: string) => {
        if (!name) return undefined
        const parts = String(name).split(/\s+/).filter(Boolean)
        if (parts.length === 1) return parts[0].slice(0, 4).toUpperCase()
        const acronym = parts.map(p => p[0]).join('').slice(0, 4).toUpperCase()
        return acronym
      }

      for (const ee of enrichedEntries) {
        try {
          // attach primaryBusiness if we can resolve from employee.primaryBusinessId
          const pbId = ee.employee?.primaryBusinessId || ee.primaryBusiness?.id || null
          ee.primaryBusiness = pbId ? (empBusinessById[pbId] || ee.primaryBusiness || null) : (ee.primaryBusiness || null)
          // If contract contains an explicit company name for pdf generation, prefer that per-entry
          const contractCompanyName = ee.contract?.pdfGenerationData?.companyName || ee.contract?.companyName
          if (contractCompanyName) {
            ee.primaryBusiness = ee.primaryBusiness || {}
            ;(ee.primaryBusiness as any).name = contractCompanyName
            ;(ee.primaryBusiness as any).shortName = computeShortName(contractCompanyName)
          } else if (ee.primaryBusiness && !ee.primaryBusiness.shortName) {
            ;(ee.primaryBusiness as any).shortName = computeShortName(((ee.primaryBusiness) as any).name)
          }

          // Ensure workDays is present: prefer stored positive value, otherwise use month required working days
          const monthRequired = getWorkingDaysInMonth(period.year, period.month)
          ee.workDays = (ee.workDays && Number(ee.workDays) > 0) ? Number(ee.workDays) : monthRequired

          // Ensure cumulative counts are present so preview & excel match
          ee.cumulativeSickDays = (ee.cumulativeSickDays !== undefined && ee.cumulativeSickDays !== null) ? Number(ee.cumulativeSickDays) : Number(ee.sickDays || 0)
          ee.cumulativeLeaveDays = (ee.cumulativeLeaveDays !== undefined && ee.cumulativeLeaveDays !== null) ? Number(ee.cumulativeLeaveDays) : Number(ee.leaveDays || 0)
          ee.cumulativeAbsenceDays = (ee.cumulativeAbsenceDays !== undefined && ee.cumulativeAbsenceDays !== null) ? Number(ee.cumulativeAbsenceDays) : Number(ee.absenceDays || 0)

          // Attach job title from employee or contract fallback for generator
          ee.jobTitle = ee.employee?.jobTitles?.title || ee.contract?.pdfGenerationData?.jobTitle || ee.jobTitle || ee.employeeJobTitle || ''
        } catch (err) {
          // non-fatal
        }
      }
    } catch (attachErr) {
      console.warn('Failed to attach primary business / compute workDays for regenerate:', attachErr)
    }

    let excelRows = enrichedEntries.map(entry => ({
      employeeNumber: entry.employeeNumber,
      employeeName: (entry as any).employeeFullName || entry.employeeName,
      employeeFirstName: (entry as any).employee?.firstName ?? (entry as any).employees?.firstName ?? null,
      employeeLastName: (entry as any).employee?.lastName ?? (entry as any).employees?.lastName ?? null,
      employeeDateOfBirth: (entry as any).employeeDateOfBirth ?? (entry as any).employee?.dateOfBirth ?? entry.dateOfBirth ?? null,
      employeeHireDate: (entry as any).employeeHireDate ?? (entry as any).employee?.hireDate ?? entry.hireDate ?? null,
      jobTitle: (entry as any).jobTitle || '',
      // include primaryBusiness info per entry so generator can pick correct shortName
      primaryBusiness: (entry.primaryBusiness && { name: entry.primaryBusiness.name, shortName: entry.primaryBusiness.shortName }) || (entry.contract && entry.contract.pdfGenerationData && entry.contract.pdfGenerationData.businessName ? { name: entry.contract.pdfGenerationData.businessName, shortName: undefined } : undefined) || (entry.employee && entry.employee.primaryBusinessId ? { name: undefined, shortName: undefined } : undefined),
      employee: entry.employee || null,
      contract: entry.contract || null,
      cumulativeSickDays: entry.cumulativeSickDays ?? entry.sickDays ?? 0,
      cumulativeLeaveDays: entry.cumulativeLeaveDays ?? entry.leaveDays ?? 0,
      cumulativeAbsenceDays: entry.cumulativeAbsenceDays ?? entry.absenceDays ?? 0,
      adjustmentsTotal: Number(entry.adjustmentsTotal || 0),
      adjustmentsAsDeductions: Number(entry.adjustmentsAsDeductions || 0),
      absenceDeduction: Number(entry.absenceDeduction ?? (entry as any).absenceAmount ?? 0),
      absenceFraction: (entry as any).absenceFraction ?? (entry as any).absenceFractionDays ?? null,
      nationalId: entry.nationalId ?? (entry as any).employees?.nationalId ?? null,
      dateOfBirth: (entry as any).employeeDateOfBirth ?? entry.dateOfBirth ?? null,
      hireDate: (entry as any).employeeHireDate ?? entry.hireDate ?? null,
      terminationDate: (entry as any).employeeTerminationDate ?? entry.terminationDate ?? null,
      workDays: entry.workDays,
      baseSalary: Number(entry.baseSalary || 0),
      commission: Number(entry.commission || 0),
      overtimePay: Number(entry.overtimePay || 0),
      perDiem: Number((entry as any).perDiem || 0),
      advanceDeductions: Number(entry.advanceDeductions || 0),
      loanDeductions: Number(entry.loanDeductions || 0),
      miscDeductions: Number(entry.miscDeductions || 0),
      grossPay: Number(entry.grossPay || 0),
      totalDeductions: Number(entry.totalDeductions || 0),
      netPay: Number(entry.netPay || 0),
      mergedBenefits: entry.mergedBenefits || [],
      totalBenefitsAmount: Number(entry.totalBenefitsAmount || 0),
      payrollEntryBenefits: (entry.payroll_entry_benefits || []).map((b: any) => ({ id: b.id, benefitTypeId: b.benefitTypeId, benefitName: b.benefitName, amount: Number(b.amount || 0), isActive: b.isActive })),
      // Statutory deductions — calculated identically to the original export
      contractualBasicSalary: Number((entry as any).contractualBasicSalary || 0),
      standardOvertimePay: Number((entry as any).standardOvertimePay || 0),
      doubleOvertimePay: Number((entry as any).doubleOvertimePay || 0),
      payeAmount: Number((entry as any).payeAmount || 0),
      aidsLevy: Number((entry as any).aidsLevy || 0),
      nssaEmployee: Number((entry as any).nssaEmployee || 0),
      nssaEmployer: Number((entry as any).nssaEmployer || 0),
      cashInLieu: Number((entry as any).cashInLieu || 0),
    }))

    // Group rows by primary company (prefer shortName, then name) and sort each group by employee last name
    try {
      const rowsByCompany: Map<string, { displayName: string; rows: any[] }> = new Map()
      for (const r of excelRows) {
        const companyDisplay = (r.primaryBusiness && (r.primaryBusiness.shortName || r.primaryBusiness.name)) || ''
        const key = String(companyDisplay || '').trim() || 'ZZZ'
        const normalized = key.toUpperCase()
        if (!rowsByCompany.has(normalized)) rowsByCompany.set(normalized, { displayName: companyDisplay, rows: [] })
        rowsByCompany.get(normalized)!.rows.push(r)
      }

      const sortedCompanyKeys = Array.from(rowsByCompany.keys()).sort()
      const sortedRows: any[] = []
      for (const k of sortedCompanyKeys) {
        const group = rowsByCompany.get(k)!.rows
        group.sort((a, b) => {
          const aLast = (a.employee && a.employee.lastName) || ''
          const bLast = (b.employee && b.employee.lastName) || ''
          return String(aLast).localeCompare(String(bLast))
        })
        sortedRows.push(...group)
      }

      excelRows = sortedRows
    } catch (sortErr) {
      // non-fatal: fall back to unsorted excelRows if grouping/sorting fails
      console.warn('Failed to group/sort excel rows by company/lastName for regenerate:', sortErr)
    }

    // (debug dump removed)

    // Use umbrella business name for umbrella payrolls, otherwise use regular business name
    const exportBusinessName = period.businesses.isUmbrellaBusiness && period.businesses.umbrellaBusinessName
      ? period.businesses.umbrellaBusinessName
      : period.businesses.name

    const excelBuffer = await generatePayrollExcel(
      {
        year: period.year,
        month: period.month,
        periodStart: period.periodStart || new Date(),
        periodEnd: period.periodEnd || new Date(),
        status: period.status
      },
      excelRows as any,
      exportBusinessName
    )

    // Build diagnostics information: per-entry diagnostics and aggregated sums
    try {
      const perEntryDiagnostics = excelRows.map((r: any) => {
        const absence = Number(r.absenceDeduction ?? 0) || Number(r.absenceAmount ?? 0) || 0
        const grossRaw = Number(r.grossPay || 0)
        const displayedGross = grossRaw - absence
        const net = displayedGross
        return {
          employeeNumber: r.employeeNumber || null,
          baseSalary: Number(r.baseSalary || 0),
          commission: Number(r.commission || 0),
          overtime: Number(r.overtimePay || 0),
          benefitsTotal: Number(r.totalBenefitsAmount || 0),
          grossRaw,
          absence,
          displayedGross,
          totalDeductions: Number(r.totalDeductions || 0),
          net
        }
      })

      const exportSums = perEntryDiagnostics.reduce((acc: any, e: any) => {
        acc.grossRaw += Number(e.grossRaw || 0)
        acc.absence += Number(e.absence || 0)
        acc.displayedGross += Number(e.displayedGross || 0)
        acc.totalDeductions += Number(e.totalDeductions || 0)
        acc.benefits += Number(e.benefitsTotal || 0)
        acc.net += Number(e.net || 0)
        return acc
      }, { grossRaw: 0, absence: 0, displayedGross: 0, totalDeductions: 0, benefits: 0, net: 0 })

      // Also compute period-like sums using the regenerate's enriched rows
      const periodLikeSums = { grossAdjusted: 0, deductions: 0, net: 0, benefits: 0 }
      for (const rRaw of excelRows) {
        const r: any = rRaw
        const grossFromTotals = Number(r.grossPay || 0)
        const absenceFromTotals = Number(r.absenceDeduction ?? 0) || 0
        const grossAdjusted = grossFromTotals - absenceFromTotals
        periodLikeSums.grossAdjusted += grossAdjusted
        periodLikeSums.deductions += Number(r.totalDeductions || 0)
        periodLikeSums.net += grossAdjusted
        periodLikeSums.benefits += Number(r.totalBenefitsAmount || 0)
      }

      // Write diagnostics JSON file so developers can inspect it after regeneration
      try {
        const diagnosticsDir = await payrollExportsDir() // MBM-384: the organization's folder
        await mkdir(diagnosticsDir, { recursive: true })
        const diagFile = path.join(diagnosticsDir, `diagnostics_${String(payrollPeriodId)}.json`)
        const diagPayload = { periodId: payrollPeriodId, exportSums, periodLikeSums, perEntryDiagnostics, generatedAt: new Date().toISOString() }
        await writeFile(diagFile, JSON.stringify(diagPayload, null, 2), 'utf8')
        console.log('Wrote diagnostics file:', diagFile)
      } catch (wErr) {
        console.warn('Failed to write diagnostics file:', wErr)
      }

      if (includeDiagnostics) {
        return NextResponse.json({ message: 'Diagnostics', periodId: payrollPeriodId, perEntryDiagnostics, exportSums, periodLikeSums }, { status: 200 })
      }
    } catch (diagErr) {
      console.warn('Diagnostics generation failed:', diagErr)
    }

    // Save new file (overwrite old file)
    const exportsDir = await payrollExportsDir() // MBM-384: the organization's folder
    await mkdir(exportsDir, { recursive: true })
    const fileName = `Payroll_${period.year}_${String(period.month).padStart(2, '0')}_${Date.now()}.xlsx`
    const filePath = path.join(exportsDir, fileName)
    await writeFile(filePath, excelBuffer)

    // Remove old file if exists
    try {
      if (existing.fileName) {
        const oldPath = (findStoredFile(`exports/payroll/${existing.fileName}`) ?? '') /* MBM-384 */
        await unlink(oldPath).catch(() => null)
      }
    } catch (e) { /* ignore */ }

    const fileUrl = `/api/payroll/exports/download?file=${fileName}`
    const fileSize = excelBuffer.length

    // Update export record and its timestamps
  const updated = await prisma.payrollExports.update({ where: { id: existing.id }, data: { fileName, fileUrl, fileSize, exportedAt: new Date(), exportedBy: user.id } })

  return NextResponse.json({ message: 'Export regenerated', export: updated, fileUrl }, { status: 200 })
  } catch (error) {
    console.error('Regenerate export error:', error)
    return NextResponse.json({ error: 'Failed to regenerate export' }, { status: 500 })
  }
}
