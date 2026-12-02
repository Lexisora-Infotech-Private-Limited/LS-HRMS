import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatINR, type PayslipRow } from '@lexisora/shared';
import { useToast } from '@/lib/toast';
import { Icon } from '@/components/icons';
import { DialogTitle, Facts, SectionHead, StatTiles, WorkHero } from '@/components/premium';
import { DataTable, type Column } from '@/components/table';
import { ErrorBlock, Loading, Modal, Tag } from '@/components/ui';
import { fmtDays, fmtHm, lpApi, lpKeys } from '../api';
import '../leavepay.css';

/** "+3.8%" / "−1.2%" change of b against a (null when there is nothing to compare). */
const pctChange = (now: number, before: number | undefined) => (before ? ((now - before) / before) * 100 : null);

export default function PayslipsPage() {
  const q = useQuery({ queryKey: lpKeys.payslips, queryFn: lpApi.myPayslips });
  const [open, setOpen] = useState<PayslipRow | null>(null);
  const { toastError } = useToast();
  const dl = (p: PayslipRow) => lpApi.downloadPayslip(p.id).catch(toastError);
  const rows = q.data ?? [];
  const regular = rows.filter((r) => r.runType === 'REGULAR');
  const latest = regular[0] ?? rows[0];
  const change = latest ? pctChange(latest.netPaise, regular[1]?.netPaise) : null;
  const idleTotal = rows.reduce((s, r) => s + r.idleDeductionPaise, 0);
  const cols: Column<PayslipRow>[] = [
    {
      key: 'm',
      header: 'Month',
      render: (p) => (
        <span className="ps-month">
          <span className="ps-month-ic" aria-hidden="true"><Icon name="receipt" size={15} /></span>
          <b>{p.month}</b>
          {p.runType !== 'REGULAR' && <Tag tone="outline">{p.runType.toLowerCase()}</Tag>}
        </span>
      ),
    },
    { key: 'w', header: 'Working days', num: true, render: (p) => fmtDays(p.workingDays) },
    {
      key: 'p',
      header: 'Paid days',
      num: true,
      render: (p) => <span className={p.paidDays < p.workingDays ? 'ps-short' : undefined} title={p.paidDays < p.workingDays ? `${fmtDays(p.workingDays - p.paidDays)} day(s) unpaid` : undefined}>{fmtDays(p.paidDays)}</span>,
    },
    { key: 'i', header: 'Idle deduction', num: true, render: (p) => <span className={p.idleDeductionPaise > 0 ? 'ps-deduct' : 'faint'}>{formatINR(p.idleDeductionPaise)}</span> },
    { key: 'n', header: 'Net pay', num: true, render: (p) => <b className="ps-net">{formatINR(p.netPaise)}</b> },
    {
      key: 'd',
      header: 'Payslip',
      render: (p) => (
        <span className="ps-actions">
          <button className="btn btn-ghost btn-sm" onClick={(e) => { e.stopPropagation(); setOpen(p); }}><Icon name="eye" size={14} />View</button>
          <button className="btn btn-soft btn-sm" onClick={(e) => { e.stopPropagation(); void dl(p); }}><Icon name="download" size={14} />Download</button>
        </span>
      ),
    },
  ];
  return (
    <div data-screen-label="My payslips" className="stack" style={{ gap: 20 }}>
      <WorkHero icon="receipt" title="My payslips" sub="Calculated from approved attendance, auto-idle time and leave." />
      {latest && (
        <StatTiles
          items={[
            {
              icon: 'wallet',
              tone: 'blue',
              label: `Net pay · ${latest.month}`,
              value: formatINR(latest.netPaise),
              sub:
                change == null ? (
                  'Latest payslip'
                ) : (
                  <span className={change >= 0 ? 'ps-up' : 'ps-down'}>
                    <Icon name={change >= 0 ? 'trendingUp' : 'arrowDown'} size={12} />
                    {`${change >= 0 ? '+' : '−'}${Math.abs(change).toFixed(1)}% vs ${regular[1]!.month}`}
                  </span>
                ),
            },
            { icon: 'layers', tone: 'violet', label: 'Gross pay', value: formatINR(latest.grossPaise), sub: `Before deductions · ${latest.month}` },
            { icon: 'calendarCheck', tone: latest.paidDays < latest.workingDays ? 'amber' : 'green', label: 'Paid days', value: `${fmtDays(latest.paidDays)} / ${fmtDays(latest.workingDays)}`, sub: latest.paidDays < latest.workingDays ? `${fmtDays(latest.workingDays - latest.paidDays)} day(s) unpaid` : 'Full month paid' },
            { icon: 'clock', tone: idleTotal > 0 ? 'amber' : 'green', label: 'Idle deductions', value: formatINR(idleTotal), sub: `Across ${rows.length} payslip${rows.length === 1 ? '' : 's'}` },
          ]}
        />
      )}
      <div className="pcard">
        <SectionHead icon="receipt" title="Payslips" count={q.data?.length} />
        {q.error ? (
          <ErrorBlock error={q.error} retry={() => q.refetch()} />
        ) : (
          <div className="ptable wk-ptable">
            <DataTable mobileCards columns={cols} rows={q.data} loading={q.isLoading} rowKey={(p) => p.id} onRowClick={setOpen} empty="Your payslips appear here once payroll is finalized." />
          </div>
        )}
      </div>
      {open && <PayslipModal row={open} onClose={() => setOpen(null)} onDownload={() => dl(open)} />}
    </div>
  );
}

function PayslipModal({ row, onClose, onDownload }: { row: PayslipRow; onClose: () => void; onDownload: () => void }) {
  const q = useQuery({ queryKey: lpKeys.payslip(row.id), queryFn: () => lpApi.payslip(row.id) });
  const d = q.data;
  const gross = d ? Math.max(1, d.totalEarningsPaise) : 1;
  const keep = d ? Math.round((d.netPaise / gross) * 100) : 0;
  return (
    <Modal
      title={<DialogTitle icon="receipt">{`Payslip · ${row.month}`}</DialogTitle>}
      onClose={onClose}
      wide
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Close</button>
          <button className="btn btn-primary" onClick={onDownload}><Icon name="download" size={15} />Download PDF</button>
        </>
      }
    >
      {q.isLoading && <Loading />}
      {q.error && <ErrorBlock error={q.error} />}
      {d && (
        <div className="stack" style={{ gap: 16 }}>
          <div className="ps-hero">
            <div className="ps-hero-main">
              <span className="ps-hero-k">Net pay · {row.month}</span>
              <span className="ps-hero-net">{formatINR(d.netPaise)}</span>
              <span className="ps-hero-words"><Icon name="building" size={13} />{d.company.name}</span>
            </div>
            <div className="ps-hero-side">
              <div><span>Paid days</span><b>{fmtDays(d.paidDays)} / {fmtDays(d.workingDays)}</b></div>
              <div><span>Pay date</span><b>{d.payDate ?? '—'}</b></div>
              <div><span>Take-home</span><b>{keep}% of gross</b></div>
            </div>
          </div>
          <Facts
            rows={[
              { icon: 'user', label: 'Employee', value: `${d.employee.name} · ${d.employee.code}` },
              { icon: 'briefcase', label: 'Designation', value: `${d.employee.designation ?? '—'}${d.employee.department ? ` · ${d.employee.department}` : ''}` },
              { icon: 'calendar', label: 'Pay date', value: d.payDate ?? '—' },
              { icon: 'calendarCheck', label: 'Days', value: `${fmtDays(d.paidDays)} paid of ${fmtDays(d.workingDays)} working${d.lopDays ? ` · ${fmtDays(d.lopDays)} LOP` : ''} · leave ${d.leave}` },
              { icon: 'clock', label: 'Idle deducted', value: `${fmtHm(d.idleMinutes)} · ${formatINR(d.idleDeductionPaise)}`, hide: !(d.idleMinutes > 0) },
              { icon: 'creditCard', label: 'Bank', value: d.employee.bankMasked ?? '—' },
            ]}
          />
          {/* How gross splits into take-home and deductions. */}
          <div className="ps-split" aria-label={`Take-home ${keep}%, deductions ${100 - keep}%`}>
            <div className="ps-split-bar">
              <span className="keep" style={{ width: `${keep}%` }} />
              <span className="ded" style={{ width: `${100 - keep}%` }} />
            </div>
            <div className="ps-split-legend">
              <span><i className="keep" />Take-home {formatINR(d.netPaise)}</span>
              <span><i className="ded" />Deductions {formatINR(d.totalDeductionsPaise)}</span>
              <span className="faint">Gross {formatINR(d.totalEarningsPaise)}</span>
            </div>
          </div>
          <div className="lp-two">
            <div className="ps-lines is-earn">
              <div className="ps-lines-h"><Icon name="trendingUp" size={15} />Earnings</div>
              <table className="lp-lines">
                <tbody>
                  {d.earnings.map((e) => <tr key={e.label}><td>{e.label}</td><td className="num">{formatINR(e.amountPaise)}</td></tr>)}
                  <tr className="total"><td>Total earnings</td><td className="num">{formatINR(d.totalEarningsPaise)}</td></tr>
                </tbody>
              </table>
            </div>
            <div className="ps-lines is-ded">
              <div className="ps-lines-h"><Icon name="arrowDown" size={15} />Deductions</div>
              <table className="lp-lines">
                <tbody>
                  {d.deductions.map((e) => <tr key={e.label}><td>{e.label}</td><td className="num">{formatINR(e.amountPaise)}</td></tr>)}
                  {!d.deductions.length && <tr><td className="faint">No deductions</td><td className="num">{formatINR(0)}</td></tr>}
                  <tr className="total"><td>Total deductions</td><td className="num">{formatINR(d.totalDeductionsPaise)}</td></tr>
                </tbody>
              </table>
            </div>
          </div>
          <div className="ps-netbar">
            <span className="ps-netbar-ic" aria-hidden="true"><Icon name="wallet" size={18} /></span>
            <div>
              <div className="ps-netbar-k">Net pay {formatINR(d.netPaise)}</div>
              <div className="faint" style={{ fontSize: 12.5 }}>{d.netInWords}</div>
            </div>
          </div>
          <div className="wk-hint">
            <Icon name="history" size={14} />
            <span>
              {d.uk
                ? `Tax year ${d.uk.taxYearLabel} to date: taxable pay ${formatINR(d.uk.ytd.taxablePayPence, { decimals: true })} · tax ${formatINR(d.uk.ytd.taxPence, { decimals: true })} · NI ${formatINR(d.uk.ytd.niEmployeePence, { decimals: true })} · pension ${formatINR(d.uk.ytd.pensionEmployeePence, { decimals: true })} · tax code ${d.uk.taxCode} · NI category ${d.uk.niCategory}`
                : <>Year to date: gross {formatINR(d.ytd.grossPaise)} · TDS {formatINR(d.ytd.tdsPaise)} · PF {formatINR(d.ytd.pfPaise)}{d.taxRegime ? ` · ${d.taxRegime === 'OLD' ? 'Old' : 'New'} tax regime` : ''}</>}
            </span>
          </div>
        </div>
      )}
    </Modal>
  );
}
