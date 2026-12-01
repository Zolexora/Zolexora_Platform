import { useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2, Download } from 'lucide-react';
import { toast } from 'sonner';
import { FormModal } from '../../components/FormModal';
import {
  bulkCreateEmployeesDirect,
  type BulkCreateMembersResponse,
  type CentralRole,
  type DirectEmployeeInput,
} from '../../lib/authServiceApi';
import { normalizePhoneInput } from './operationalRoles';

interface BulkCreateMembersModalProps {
  isOpen: boolean;
  orgId: string;
  assignableRoles: CentralRole[];
  memberFallbackOrgRoleId?: string;
  onClose: () => void;
  onSuccess: () => void;
}

interface ParsedMemberRow {
  rowNum: number;
  legal_name: string;
  phone_number?: string;
  alt_phone?: string;
  email?: string;
  roleLabel: string;
  resolvedRole?: CentralRole;
  password: string;
  error?: string;
}

const inputCls =
  'w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none';

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function escapeCsvCell(val: string | number | null | undefined): string {
  const s = val == null ? '' : String(val);
  return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
}

function downloadTemplate() {
  const headers = ['legal_name', 'phone', 'alt_phone', 'email', 'role', 'password'];
  const examples = [
    ['Acme Logistics Pvt Ltd', '9876543210', '', 'ops@acmelogistics.com', 'Client', 'WelcomePass2026!'],
    ['Rajesh Kumar', '9876500111', '9876500112', 'rajesh.driver@gmail.com', 'Driver', 'DriverPass2026!'],
    ['Metro Fleet Partners', '9811122233', '', 'dispatch@metrofleet.in', 'Vendor', 'VendorPass2026!'],
  ];
  const csv = [headers.join(','), ...examples.map((r) => r.map(escapeCsvCell).join(','))].join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'members_bulk_template.csv';
  a.click();
  URL.revokeObjectURL(url);
}

export function BulkCreateMembersModal({
  isOpen,
  orgId,
  assignableRoles,
  memberFallbackOrgRoleId,
  onClose,
  onSuccess,
}: BulkCreateMembersModalProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [defaultRoleId, setDefaultRoleId] = useState('');
  const [defaultPassword, setDefaultPassword] = useState('');
  const [rawCsv, setRawCsv] = useState('');
  const [parseError, setParseError] = useState('');
  const [result, setResult] = useState<BulkCreateMembersResponse | null>(null);

  const effectiveDefaultRole = useMemo(
    () => assignableRoles.find((r) => r.id === defaultRoleId) ?? assignableRoles[0],
    [assignableRoles, defaultRoleId],
  );

  const parsedRows = useMemo<ParsedMemberRow[]>(() => {
    const trimmed = rawCsv.trim();
    if (!trimmed) return [];
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) return [];

    const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
    const findIdx = (names: string[]) => headers.findIndex((h) => names.includes(h));

    const nameIdx = findIdx(['legal_name', 'name', 'full_name']);
    const phoneIdx = findIdx(['phone', 'phone_number', 'mobile']);
    const altPhoneIdx = findIdx(['alt_phone', 'alternate_phone', 'secondary_phone']);
    const emailIdx = findIdx(['email', 'email_address']);
    const roleIdx = findIdx(['role', 'role_name']);
    const passIdx = findIdx(['password', 'initial_password']);

    if (nameIdx === -1 && phoneIdx === -1 && emailIdx === -1) return [];

    const roleLookup = new Map<string, CentralRole>();
    for (const r of assignableRoles) {
      roleLookup.set(r.name.trim().toLowerCase(), r);
      roleLookup.set(r.key.trim().toLowerCase(), r);
    }

    const out: ParsedMemberRow[] = [];
    for (let i = 1; i < Math.min(lines.length, 201); i++) {
      const cells = parseCsvLine(lines[i]);
      const legal_name = nameIdx >= 0 ? (cells[nameIdx] ?? '') : '';
      const phone_number = phoneIdx >= 0 ? normalizePhoneInput(cells[phoneIdx] ?? '') : undefined;
      const alt_phone = altPhoneIdx >= 0 ? normalizePhoneInput(cells[altPhoneIdx] ?? '') : undefined;
      const emailRaw = emailIdx >= 0 ? (cells[emailIdx] ?? '').trim().toLowerCase() : '';
      const email = emailRaw || undefined;
      const roleCell = roleIdx >= 0 ? (cells[roleIdx] ?? '').trim() : '';
      const resolvedRole = roleCell ? roleLookup.get(roleCell.toLowerCase()) : effectiveDefaultRole;
      const rowPass = passIdx >= 0 ? (cells[passIdx] ?? '').trim() : '';
      const password = rowPass || defaultPassword.trim();

      let error: string | undefined;
      if (!legal_name) error = 'Missing Legal Name';
      else if (!phone_number && !email) error = 'Need Phone or Email';
      else if (!resolvedRole) error = roleCell ? `Unknown role "${roleCell}"` : 'Select a role';
      else if (password.length < 12) error = 'Password must be 12+ characters';

      out.push({
        rowNum: i,
        legal_name,
        phone_number,
        alt_phone,
        email,
        roleLabel: resolvedRole?.name || roleCell || '—',
        resolvedRole,
        password,
        error,
      });
    }
    return out;
  }, [rawCsv, assignableRoles, effectiveDefaultRole, defaultPassword]);

  const validRows = useMemo(() => parsedRows.filter((r) => !r.error && r.resolvedRole), [parsedRows]);

  const bulkMutation = useMutation({
    mutationFn: () => {
      const employees: DirectEmployeeInput[] = validRows.map((row) => {
        const role = row.resolvedRole!;
        const rolePayload =
          role.scope === 'org'
            ? { org_role_id: role.id }
            : {
                ...(memberFallbackOrgRoleId ? { org_role_id: memberFallbackOrgRoleId } : {}),
                product_roles: { [role.scope]: role.id },
              };
        return {
          legal_name: row.legal_name,
          ...(row.phone_number ? { phone_number: row.phone_number } : {}),
          ...(row.alt_phone ? { alt_phone: row.alt_phone } : {}),
          ...(row.email ? { email: row.email } : {}),
          password: row.password,
          ...rolePayload,
        };
      });
      return bulkCreateEmployeesDirect({ org_id: orgId, employees });
    },
    onSuccess: (res) => {
      setResult(res);
      if (res.created_count > 0) {
        toast.success(`Created ${res.created_count} member${res.created_count === 1 ? '' : 's'}`);
        onSuccess();
      } else {
        toast.error('No members were created; inspect row errors below.');
      }
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    setParseError('');
    setResult(null);
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      if (!text.trim().includes('\n')) {
        setParseError('CSV must include a header row and at least one data row.');
      }
      setRawCsv(text);
    };
    reader.onerror = () => setParseError('Unable to read file');
    reader.readAsText(file);
  };

  const downloadCreatedCsv = () => {
    if (!result?.created.length) return;
    const header = ['legal_name', 'zolexora_id', 'phone', 'alt_phone', 'email', 'status'];
    const lines = [
      header.join(','),
      ...result.created.map((c) =>
        [c.legal_name, c.zolexora_id, c.phone_number, c.alt_phone, c.email, c.status].map(escapeCsvCell).join(','),
      ),
    ];
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `created_members_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleClose = () => {
    setRawCsv('');
    setParseError('');
    setResult(null);
    if (fileRef.current) fileRef.current.value = '';
    onClose();
  };

  return (
    <FormModal
      isOpen={isOpen}
      onClose={handleClose}
      size="wide"
      title="Bulk Create Members & Logins"
      subtitle="Upload or paste CSV rows (up to 200 users) to create Clients, Drivers, Vendors, or Staff with logins."
      bodyClassName="space-y-4"
      footer={
        <>
          <button
            type="button"
            onClick={handleClose}
            className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
          >
            {result ? 'Close' : 'Cancel'}
          </button>
          {!result && (
            <button
              type="button"
              disabled={validRows.length === 0 || bulkMutation.isPending}
              onClick={() => bulkMutation.mutate()}
              className="rounded-xl bg-cyan-600 px-5 py-2 text-sm font-semibold text-white hover:bg-cyan-500 disabled:opacity-50 transition"
            >
              {bulkMutation.isPending ? 'Creating…' : `Create ${validRows.length} Member${validRows.length === 1 ? '' : 's'}`}
            </button>
          )}
        </>
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3 text-xs">
        <span className="text-slate-400">
          Columns: <span className="font-mono text-slate-200">legal_name, phone, alt_phone, email, role, password</span>
        </span>
        <button
          type="button"
          onClick={downloadTemplate}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 font-medium text-slate-200 hover:bg-slate-700 transition shrink-0"
        >
          <Download className="h-3.5 w-3.5" />
          Download Template
        </button>
      </div>

      {!result ? (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block text-xs font-medium text-slate-300">
              Default Role (when row &quot;role&quot; is blank)
              <select
                className={`${inputCls} mt-1.5`}
                value={effectiveDefaultRole?.id || ''}
                onChange={(e) => setDefaultRoleId(e.target.value)}
              >
                {assignableRoles.map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </select>
            </label>

            <label className="block text-xs font-medium text-slate-300">
              Default Password (optional, 12+ chars if row omits)
              <input
                type="password"
                minLength={12}
                placeholder="Shared initial password (optional)"
                className={`${inputCls} mt-1.5`}
                value={defaultPassword}
                onChange={(e) => setDefaultPassword(e.target.value)}
              />
            </label>
          </div>

          <div className="space-y-2">
            <input
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              onChange={handleFileChange}
              className="block w-full text-xs text-slate-400 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-800 file:px-4 file:py-2 file:text-xs file:font-semibold file:text-white hover:file:bg-slate-700 cursor-pointer"
            />
            <textarea
              rows={4}
              value={rawCsv}
              onChange={(e) => {
                setParseError('');
                setRawCsv(e.target.value);
              }}
              placeholder={'Or paste CSV directly:\nlegal_name,phone,alt_phone,email,role,password\nRajesh Kumar,9876500111,,rajesh.driver@gmail.com,Driver,DriverPass2026!'}
              className={`${inputCls} font-mono text-xs`}
            />
            {parseError && (
              <p className="flex items-center gap-1 text-xs text-red-400">
                <AlertCircle className="h-3.5 w-3.5" />
                {parseError}
              </p>
            )}
          </div>

          {parsedRows.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs text-slate-400">
                Parsed <span className="font-semibold text-white">{parsedRows.length}</span> row{parsedRows.length === 1 ? '' : 's'} —{' '}
                <span className="text-emerald-400 font-medium">{validRows.length} ready</span>
                {parsedRows.length - validRows.length > 0 && (
                  <span className="text-red-400 font-medium"> · {parsedRows.length - validRows.length} invalid</span>
                )}
              </p>
              <div className="max-h-52 overflow-auto rounded-lg border border-slate-800">
                <table className="w-full text-left text-xs text-slate-300">
                  <thead className="bg-slate-800/80 text-slate-400 sticky top-0">
                    <tr>
                      <th className="px-3 py-2">#</th>
                      <th className="px-3 py-2">Legal Name</th>
                      <th className="px-3 py-2">Phone / Alt</th>
                      <th className="px-3 py-2">Email</th>
                      <th className="px-3 py-2">Role</th>
                      <th className="px-3 py-2">Check</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {parsedRows.slice(0, 50).map((r) => (
                      <tr key={r.rowNum}>
                        <td className="px-3 py-2 text-slate-500">{r.rowNum}</td>
                        <td className="px-3 py-2 text-white">{r.legal_name || '—'}</td>
                        <td className="px-3 py-2 font-mono">{[r.phone_number, r.alt_phone].filter(Boolean).join(' / ') || '—'}</td>
                        <td className="px-3 py-2">{r.email || '—'}</td>
                        <td className="px-3 py-2 text-cyan-300">{r.roleLabel}</td>
                        <td className="px-3 py-2">
                          {r.error ? (
                            <span className="text-red-400">{r.error}</span>
                          ) : (
                            <span className="text-emerald-400">Ready</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-xs">
            <div className="flex items-center gap-3">
              <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0" />
              <div>
                <p className="font-semibold text-white">
                  {result.created_count} created · {result.failed_count} failed (out of {result.total})
                </p>
                <p className="text-slate-400">Download the generated Zolexora login IDs to share with your members.</p>
              </div>
            </div>
            {result.created_count > 0 && (
              <button
                type="button"
                onClick={downloadCreatedCsv}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 font-semibold text-white hover:bg-cyan-500"
              >
                <Download className="h-3.5 w-3.5" />
                Download Created Logins
              </button>
            )}
          </div>

          {result.errors.length > 0 && (
            <div className="max-h-44 overflow-auto rounded-lg border border-red-900/40 bg-red-950/20 p-3 space-y-1.5 text-xs">
              <p className="font-semibold text-red-300">Failed Rows:</p>
              {result.errors.map((err, i) => (
                <div key={i} className="text-red-200">
                  Row {err.row} ({err.legal_name || err.identifier || 'unknown'}): {err.message}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </FormModal>
  );
}
