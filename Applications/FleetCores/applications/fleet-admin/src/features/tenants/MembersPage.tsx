import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Users, Calendar, RefreshCw, AlertCircle, Crown, ChevronLeft, ChevronRight } from 'lucide-react';
import { apiClient } from '../../lib/api';

interface Member {
  id: string;
  organisation_id: string;
  organisation_name: string;
  organisation_status: string;
  user_id: string;
  status: string;
  is_creator: boolean;
  is_commander: boolean;
  created_at: string;
}

interface MemberPage {
  items: Member[];
  total: number;
  limit: number;
  offset: number;
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function MembersPage() {
  const [offset, setOffset] = useState(0);
  const { data: page, isLoading, error, refetch } = useQuery<MemberPage>({
    queryKey: ['admin-members', offset],
    queryFn: () => apiClient(`/api/v1/admin/members?limit=100&offset=${offset}`),
    retry: false,
  });
  const members = page?.items ?? [];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-white">Member Overview</h1>
          <p className="mt-0.5 text-sm text-silver-500">View members across all tenant organisations.</p>
        </div>
        <div className="flex items-center gap-3">
          <span className="rounded-full border border-silver-800 bg-brand-near px-3 py-1 text-xs font-medium text-silver-400">
            {page?.total ?? '—'} total members
          </span>
          <button onClick={() => refetch()} className="flex items-center gap-2 rounded-xl border border-silver-800 bg-brand-near px-3 py-2 text-xs font-medium text-silver-300 hover:bg-silver-900 transition">
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-silver-800 bg-silver-900/30 px-4 py-3 text-sm text-silver-300">
          <AlertCircle className="h-4 w-4 flex-shrink-0 text-silver-500" />
          {(error as Error).message}. Make sure your account has Platform Admin privileges.
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-silver-900/60 bg-brand-near/40">
        {isLoading ? (
          <div className="flex items-center justify-center py-20 text-silver-500 text-sm"><RefreshCw className="mr-2 h-4 w-4 animate-spin" /> Loading…</div>
        ) : members.length === 0 ? (
          <div className="flex flex-col items-center py-20 text-silver-600"><Users className="mb-3 h-8 w-8" /><p className="text-sm">No members found.</p></div>
        ) : (
          <table className="w-full text-sm">
            <thead><tr className="border-b border-silver-900/60 bg-brand-near/80">
              <th className="px-5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-silver-600">Member</th>
              <th className="px-5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-silver-600">Organisation</th>
              <th className="px-5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-silver-600">Role</th>
              <th className="px-5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-silver-600">Status</th>
              <th className="hidden px-5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-silver-600 md:table-cell">Joined</th>
            </tr></thead>
            <tbody className="divide-y divide-silver-900/30">
              {members.map(member => <tr key={member.id} className="hover:bg-silver-900/10 transition">
                <td className="px-5 py-3"><span className="font-mono text-xs text-silver-400">{member.user_id}</span></td>
                <td className="px-5 py-3"><div className="text-xs font-medium text-silver-200">{member.organisation_name}</div><div className="mt-0.5 text-[10px] text-silver-600">{member.organisation_status}</div></td>
                <td className="px-5 py-3"><div className="flex items-center gap-1.5">{member.is_commander && <Crown className="h-3 w-3 text-silver-300" />}<span className="text-xs text-silver-300">{member.is_commander ? 'Commander' : member.is_creator ? 'Creator' : 'Member'}</span></div></td>
                <td className="px-5 py-3"><span className={`text-xs font-medium ${member.status === 'ACTIVE' ? 'text-silver-200' : 'text-silver-600'}`}>{member.status}</span></td>
                <td className="hidden px-5 py-3 md:table-cell"><div className="flex items-center gap-1.5 text-xs text-silver-600"><Calendar className="h-3 w-3" />{formatDate(member.created_at)}</div></td>
              </tr>)}
            </tbody>
          </table>
        )}
      </div>
      <div className="flex items-center justify-between text-xs text-silver-500">
        <span>{page?.total ?? 0} members · showing {page?.total ? offset + 1 : 0}–{Math.min(offset + members.length, page?.total ?? 0)}</span>
        <div className="flex gap-2">
          <button disabled={offset === 0 || isLoading} onClick={() => setOffset(Math.max(0, offset - 100))} className="inline-flex items-center gap-1 rounded-lg border border-silver-800 px-3 py-1.5 disabled:opacity-40"><ChevronLeft className="h-3 w-3" />Previous</button>
          <button disabled={!page || offset + page.limit >= page.total || isLoading} onClick={() => setOffset(offset + 100)} className="inline-flex items-center gap-1 rounded-lg border border-silver-800 px-3 py-1.5 disabled:opacity-40">Next<ChevronRight className="h-3 w-3" /></button>
        </div>
      </div>
    </div>
  );
}
